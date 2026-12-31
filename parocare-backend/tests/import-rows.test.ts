import { describe, expect, it } from 'vitest';

import { parseCsv } from '../src/shared/csv/csv.js';
import { clientMatch } from '../src/modules/clients/domain/duplicates.js';
import {
  caregiverMatch,
  clientRowMatch,
  markDuplicates,
  readCaregivers,
  readClients,
  refuseUnknownSkills,
} from '../src/modules/portability/domain/import-rows.js';

describe('parseCsv', () => {
  it('reads quoted fields, doubled quotes, line breaks and a byte-order mark', () => {
    const text = '﻿name,notes\r\n"Chen, Margaret","Says ""hi""\nevery day"\r\n\r\nBob,\n';
    expect(parseCsv(text)).toEqual([
      ['name', 'notes'],
      ['Chen, Margaret', 'Says "hi"\nevery day'],
      ['Bob', ''],
    ]);
  });
});

describe('client rows', () => {
  it('accepts headers in any case and reads optional parts', () => {
    const file = readClients(
      parseCsv(
        'Name,Date of Birth,Status,Contact Name,Contact Phone,Contact Can Authorize,Address Line1,City,Postal Code,Service Frequency\n' +
          'Margaret Chen,1942-03-12,Active,David Chen,604-555-0100,yes,1412 Oak St,Vancouver,V6H 1C1,Weekdays\n',
      ),
    );
    expect(file.problems).toEqual([]);
    const [row] = file.rows;
    expect(row?.status).toBe('ready');
    expect(row?.value).toMatchObject({
      name: 'Margaret Chen',
      status: 'active',
      contact: { name: 'David Chen', canAuthorize: true },
      location: { city: 'Vancouver', province: 'BC' },
      requirements: { serviceFrequency: 'Weekdays' },
    });
  });

  it('reports each problem on its row and keeps the others', () => {
    const file = readClients(
      parseCsv(
        'name,date_of_birth,status,city\n,1942-13-40,discharged,\nOk Person,,,\nPart Address,,,Vancouver\n',
      ),
    );
    expect(file.rows.map((row) => row.status)).toEqual(['error', 'ready', 'error']);
    expect(file.rows[0]?.problems).toEqual([
      'name is missing',
      'date of birth must be a date written as YYYY-MM-DD',
      'status must be one of: inquiry, active',
    ]);
    expect(file.rows[2]?.problems).toEqual([
      'an address needs address line1, city and postal code',
    ]);
    expect(file.rows[0]?.line).toBe(2);
  });

  it('refuses a file with unknown or missing columns', () => {
    expect(readClients(parseCsv('full_name,ssn\nA,1\n')).problems).toEqual([
      'Unknown columns: full_name, ssn',
      'Missing columns: name',
    ]);
    expect(readClients(parseCsv('name\n')).problems).toEqual([
      'The file has no rows below the header',
    ]);
  });

  it('marks clients already stored and repeats within the file', () => {
    const file = readClients(
      parseCsv(
        'name,date_of_birth\nMargaret Chen,1942-03-12\nmargaret  chen,\nNew Person,2000-01-01\nNew Person,2000-01-01\nNew Person,1999-01-01\n',
      ),
    );
    const known = new Set(
      clientMatch.stored({ name: 'Margaret Chen', dateOfBirth: '1942-03-12', phones: [] }),
    );
    const marked = markDuplicates(file.rows, clientRowMatch, known);
    expect(marked.map((row) => row.status)).toEqual([
      'duplicate',
      'duplicate',
      'ready',
      'duplicate',
      'ready',
    ]);
    expect(marked[3]?.problems).toEqual(['Repeats line 4 of this file']);
  });

  it('marks the same name with the same contact phone, whatever the birth date', () => {
    const file = readClients(
      parseCsv(
        'name,date_of_birth,contact_name,contact_phone\n' +
          'Ann Lee,1950-01-01,Kim Lee,+1 (604) 555-0100\n' +
          'Ann Lee,1950-01-01,Kim Lee,604-555-0199\n',
      ),
    );
    const known = new Set(
      clientMatch.stored({ name: 'ann  lee', dateOfBirth: '1980-01-01', phones: ['6045550100'] }),
    );
    const [same, other] = markDuplicates(file.rows, clientRowMatch, known);
    expect(same?.problems).toEqual(['Matches a record already in Parocare']);
    expect(other?.problems).toEqual(['Repeats line 2 of this file']);
  });

  it('needs an address and a reachable contact for an active client only', () => {
    const columns =
      'name,status,contact_name,contact_phone,contact_email,address_line1,city,postal_code';
    const address = '1 Oak St,Vancouver,V6H 1C1';
    const file = readClients(
      parseCsv(
        [
          columns,
          'Nothing,active,,,,,,',
          `No Phone,active,Kim,,,${address}`,
          `Not A Phone,active,Kim,n/a,,${address}`,
          'No Address,active,Kim,604-555-0100,,,,',
          `By Phone,active,Kim,604-555-0100,,${address}`,
          `By Email,active,Kim,,kim@example.com,${address}`,
          'Inquiry,inquiry,,,,,,',
        ].join('\n'),
      ),
    );
    const contact = 'an active client needs a contact with a phone number or email';
    const place = 'an active client needs an address';
    expect(file.rows.map((row) => row.problems)).toEqual([
      [place, contact],
      [contact],
      [contact],
      [place],
      [],
      [],
      [],
    ]);
  });
});

describe('caregiver rows', () => {
  it('reads lists, hours and an engagement', () => {
    const file = readCaregivers(
      parseCsv(
        'name,email,phone,skills,service_areas,preferred_weekly_hours,engagement_type,engagement_start\n' +
          'Asha Patel,ASHA@example.com,604-555-0110,Lifting; Dementia,Vancouver|Burnaby,37.5,Employee,2026-01-01\n',
      ),
    );
    expect(file.rows[0]?.value).toMatchObject({
      email: 'asha@example.com',
      status: 'onboarding',
      skills: ['Lifting', 'Dementia'],
      serviceAreas: ['Vancouver', 'Burnaby'],
      preferredWeeklyMinutes: 2250,
      engagement: { type: 'employee', startsOn: '2026-01-01' },
    });
  });

  it('needs both engagement columns together, and a valid email', () => {
    const file = readCaregivers(
      parseCsv('name,email,phone,engagement_type\nA,not-an-email,604-555-0100,contractor\n'),
    );
    expect(file.rows[0]?.problems).toEqual([
      'engagement start is missing for the engagement type given',
      'email is not a valid email address',
    ]);
  });

  it('needs a phone number', () => {
    expect(readCaregivers(parseCsv('name\nA\n')).problems).toEqual(['Missing columns: phone']);
    const file = readCaregivers(parseCsv('name,phone\nA,\nB,none\nC,604 555 0100\n'));
    expect(file.rows.map((row) => row.problems)).toEqual([
      ['phone is missing'],
      ['phone is not a phone number'],
      [],
    ]);
  });

  it('refuses rows with a skill outside the list, and names it', () => {
    const file = readCaregivers(
      parseCsv('name,phone,skills\nA,604-555-0100,Lifting; Liftng\nB,604-555-0101,Lifting\n'),
    );
    const rows = refuseUnknownSkills(file.rows, new Set(['Liftng']));
    expect(rows.map((row) => row.status)).toEqual(['error', 'ready']);
    expect(rows[0]).toMatchObject({ value: null, problems: ['not in your skill list: Liftng'] });
  });

  it('matches on email, or on name and phone', () => {
    const file = readCaregivers(
      parseCsv('name,email,phone\nA,a@x.ca,604-555-0111\nB,,604-555-0100\nB,,(604) 555 0100\n'),
    );
    const known = new Set(caregiverMatch.stored({ name: 'Other', email: 'A@X.ca', phone: null }));
    expect(markDuplicates(file.rows, caregiverMatch, known).map((row) => row.status)).toEqual([
      'duplicate',
      'ready',
      'duplicate',
    ]);
  });
});

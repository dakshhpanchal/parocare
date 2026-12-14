import { describe, expect, it } from 'vitest';

import { parseCsv } from '../src/shared/csv/csv.js';
import {
  caregiverMatch,
  clientMatch,
  markDuplicates,
  readCaregivers,
  readClients,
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
        'Name,Date of Birth,Status,Contact Name,Contact Can Authorize,Address Line1,City,Postal Code,Service Frequency\n' +
          'Margaret Chen,1942-03-12,Active,David Chen,yes,1412 Oak St,Vancouver,V6H 1C1,Weekdays\n',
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
      clientMatch.stored({ name: 'Margaret Chen', dateOfBirth: '1942-03-12' }),
    );
    const marked = markDuplicates(file.rows, clientMatch, known);
    expect(marked.map((row) => row.status)).toEqual([
      'duplicate',
      'duplicate',
      'ready',
      'duplicate',
      'ready',
    ]);
    expect(marked[3]?.problems).toEqual(['Repeats line 4 of this file']);
  });
});

describe('caregiver rows', () => {
  it('reads lists, hours and an engagement', () => {
    const file = readCaregivers(
      parseCsv(
        'name,email,skills,service_areas,preferred_weekly_hours,engagement_type,engagement_start\n' +
          'Asha Patel,ASHA@example.com,Lifting; Dementia,Vancouver|Burnaby,37.5,Employee,2026-01-01\n',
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
      parseCsv('name,email,engagement_type\nA,not-an-email,contractor\n'),
    );
    expect(file.rows[0]?.problems).toEqual([
      'engagement start is missing for the engagement type given',
      'email is not a valid email address',
    ]);
  });

  it('matches on email, or on name and phone', () => {
    const file = readCaregivers(
      parseCsv('name,email,phone\nA,a@x.ca,\nB,,604-555-0100\nB,,(604) 555 0100\n'),
    );
    const known = new Set(caregiverMatch.stored({ name: 'Other', email: 'A@X.ca', phone: null }));
    expect(markDuplicates(file.rows, caregiverMatch, known).map((row) => row.status)).toEqual([
      'duplicate',
      'ready',
      'duplicate',
    ]);
  });
});

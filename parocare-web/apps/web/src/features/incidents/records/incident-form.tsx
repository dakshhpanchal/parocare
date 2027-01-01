'use client';

import { Permission, useCan } from '@parocare/permissions';
import { Button } from '@parocare/ui';
import { useCallback, useState } from 'react';
import { z } from 'zod';

import { useRecord, useRecordPage, type Data } from '../../records/api';
import type { Client } from '../../clients/records/model';
import { minuteOf, timeRange } from '../../records/clock-text';
import { FormDialog, type Field } from '../../records/form-dialog';
import { blankToNull, optional, required } from '../../records/values';
import { INCIDENT_KINDS, SEVERITIES, type IncidentDetail } from './model';

type Account = Data<'/api/v1/identity/accounts'>[number];
type Caregiver = { id: string; name: string };
type DayVisit = Data<'/api/v1/incidents/visits'>[number];

const time = z.union([z.literal(''), z.string().regex(/^\d{2}:\d{2}$/, 'Choose a time')]);
const date = z.union([z.literal(''), z.iso.date('Choose a date')]);

const schema = z
  .object({
    kind: z.enum(['incident', 'complaint', 'medication', 'error', 'other']),
    summary: required('a short summary'),
    description: optional(5000),
    severity: z.union([z.literal(''), z.enum(['low', 'medium', 'high'])]),
    occurredOn: date,
    occurredTime: time,
    knewOn: date,
    knewTime: time,
    ownerId: z.string(),
    clientId: z.string(),
    caregiverId: z.string(),
    visitId: z.string(),
  })
  .superRefine((values, context) => {
    if (!values.severity) {
      context.addIssue({ code: 'custom', path: ['severity'], message: 'Choose how serious it is' });
    }
    for (const [day, clock] of [
      ['occurredOn', 'occurredTime'],
      ['knewOn', 'knewTime'],
    ] as const) {
      if (values[clock] && !values[day]) {
        context.addIssue({ code: 'custom', path: [day], message: 'Choose the date too' });
      }
    }
  });
type Values = z.infer<typeof schema>;

const none = (label: string) => ({ value: '', label });

/** Pick lists for owner, client and caregiver; any the user may not read stay empty. */
function useChoices() {
  const canAccounts = useCan(Permission.identity.accounts.read);
  const accounts = useRecordPage<Account>('/identity/accounts', { pageSize: 100, sort: 'name' });
  const clients = useRecordPage<Client>('/clients', { pageSize: 100, direction: 'asc' });
  const caregivers = useRecordPage<Caregiver>('/caregivers', { pageSize: 100, direction: 'asc' });
  const staff = canAccounts
    ? (accounts.data?.items ?? []).filter(
        (account) =>
          account.status === 'active' && account.roles.some((role) => role !== 'caregiver'),
      )
    : [];
  return {
    owners: [none('Nobody yet'), ...staff.map((item) => ({ value: item.id, label: item.name }))],
    clients: [
      none('None'),
      ...(clients.data?.items ?? []).map((item) => ({ value: item.id, label: item.name })),
    ],
    caregivers: [
      none('None'),
      ...(caregivers.data?.items ?? []).map((item) => ({ value: item.id, label: item.name })),
    ],
  };
}

/** The client's visits on the day it happened, so the incident can point at one. */
function useVisitChoices() {
  const [pick, setPick] = useState({ clientId: '', date: '' });
  const ready = Boolean(pick.clientId && pick.date);
  const visits = useRecord<DayVisit[]>(
    `/incidents/visits?clientId=${pick.clientId}&date=${pick.date}`,
    ready,
  );
  const onValues = useCallback((values: Values) => {
    setPick((current) =>
      current.clientId === values.clientId && current.date === values.occurredOn
        ? current
        : { clientId: values.clientId, date: values.occurredOn },
    );
  }, []);
  const options = [
    none(ready ? 'Not linked to a visit' : 'Pick the client and the date first'),
    ...(ready ? (visits.data ?? []) : []).map((visit) => ({
      value: visit.id,
      label: `${timeRange(visit)}${visit.caregiverName ? ` · ${visit.caregiverName}` : ' · nobody assigned'}${visit.service ? ` · ${visit.service}` : ''}`,
    })),
  ];
  return { options, onValues, empty: ready && visits.data?.length === 0 };
}

const SEVERITY_HINT =
  'Low: no harm, a note for the record. Medium: someone could have been hurt or upset, follow up this week. High: harm, a safety risk or a family or legal complaint, act today.';

function useFields() {
  const choices = useChoices();
  const visits = useVisitChoices();
  const fields = (): readonly Field[] => [
    {
      name: 'kind',
      label: 'Type',
      type: 'select',
      options: Object.entries(INCIDENT_KINDS).map(([value, label]) => ({ value, label })),
    },
    { name: 'summary', label: 'What happened, in a line' },
    { name: 'description', label: 'Details', type: 'textarea' },
    {
      name: 'severity',
      label: 'Severity',
      type: 'select',
      hint: SEVERITY_HINT,
      options: [
        none('Choose…'),
        ...Object.entries(SEVERITIES).map(([value, { label }]) => ({ value, label })),
      ],
    },
    { name: 'occurredOn', label: 'Date it happened', type: 'date' },
    { name: 'occurredTime', label: 'Time it happened (if known)', type: 'time' },
    { name: 'knewOn', label: 'Date the office found out', type: 'date' },
    { name: 'knewTime', label: 'Time the office found out', type: 'time' },
    { name: 'clientId', label: 'Client', type: 'select', options: choices.clients },
    {
      name: 'visitId',
      label: 'Visit',
      type: 'select',
      options: visits.options,
      ...(visits.empty ? { hint: 'This client had no visits that day.' } : {}),
    },
    { name: 'caregiverId', label: 'Caregiver', type: 'select', options: choices.caregivers },
    {
      name: 'ownerId',
      label: 'Owner (who follows it up)',
      type: 'select',
      hint: 'An incident can only be resolved once it has an owner.',
      options: choices.owners,
    },
  ];
  return { fields, onValues: visits.onValues };
}

const wall = (day: string, clock: string) =>
  day ? { date: day, minute: clock ? minuteOf(clock) : 0 } : null;

const body = (values: Values) => ({
  kind: values.kind,
  summary: values.summary,
  description: blankToNull(values.description),
  severity: values.severity || 'medium',
  occurredAt: wall(values.occurredOn, values.occurredTime),
  officeKnewAt: wall(values.knewOn, values.knewTime),
  ownerId: blankToNull(values.ownerId),
  clientId: blankToNull(values.clientId),
  caregiverId: blankToNull(values.caregiverId),
  visitId: blankToNull(values.visitId),
});

const blank: Values = {
  kind: 'incident',
  summary: '',
  description: '',
  severity: '',
  occurredOn: '',
  occurredTime: '',
  knewOn: '',
  knewTime: '',
  ownerId: '',
  clientId: '',
  caregiverId: '',
  visitId: '',
};

/** "2026-02-02 10:00" from the server, back into the form's date and time. */
function split(text: string | null): [string, string] {
  if (!text) return ['', ''];
  const [day = '', clock = ''] = text.split(' ');
  return [day, clock === '00:00' ? '' : clock.slice(0, 5)];
}

export function ReportIncident() {
  const { fields, onValues } = useFields();
  return (
    <FormDialog
      title="Report an incident"
      description="For example a fall, a complaint, a medication mistake or a safety worry."
      trigger={<Button>Report incident</Button>}
      schema={schema}
      fields={fields}
      onValues={onValues}
      initial={blank}
      write={(values) => ({ method: 'POST', path: '/incidents', body: body(values) })}
      done="Incident recorded"
    />
  );
}

export function EditIncident({ incident }: { incident: IncidentDetail }) {
  const { fields, onValues } = useFields();
  const [occurredOn, occurredTime] = split(incident.occurredAt);
  const [knewOn, knewTime] = split(incident.officeKnewAt);
  return (
    <FormDialog
      title="Edit incident"
      description="Changes to the type, severity or owner are added to the timeline."
      trigger={<Button variant="outline">Edit</Button>}
      schema={schema}
      fields={fields}
      onValues={onValues}
      initial={{
        kind: incident.kind,
        summary: incident.summary,
        description: incident.description ?? '',
        severity: incident.severity,
        occurredOn,
        occurredTime,
        knewOn,
        knewTime,
        ownerId: incident.ownerId ?? '',
        clientId: incident.clientId ?? '',
        caregiverId: incident.caregiverId ?? '',
        visitId: incident.visitId ?? '',
      }}
      write={(values) => ({
        method: 'PATCH',
        path: `/incidents/${incident.id}`,
        body: { ...body(values), version: incident.version },
      })}
      done="Incident saved"
    />
  );
}

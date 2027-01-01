'use client';

import { Can, Permission } from '@parocare/permissions';
import { Button } from '@parocare/ui';
import { z } from 'zod';

import type { Data } from '../../records/api';
import { FormDialog, type Field } from '../../records/form-dialog';
import { centsToText, moneyText, optionalMoney, toCents } from '../../records/money';
import {
  blankToNull,
  formatDate,
  optional,
  optionalDate,
  requiredDate,
} from '../../records/values';

export type Agreement = Data<'/api/v1/billing/agreements'>[number];

const whole = (max: number) =>
  z
    .string()
    .trim()
    .refine(
      (value) => !value || (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= max),
      `Use 1 to ${max}, or leave blank`,
    );

const schema = z.object({
  basis: z.enum(['actual', 'scheduled']),
  rate: optionalMoney,
  minimumMinutes: whole(1440),
  roundingMinutes: whole(60),
  roundingMethod: z.enum(['up', 'nearest', 'down']),
  taxPercent: z
    .string()
    .trim()
    .refine(
      (value) => !value || (/^\d+(\.\d{1,2})?$/.test(value) && Number(value) <= 50),
      'Use 0 to 50, or leave blank',
    ),
  startsOn: requiredDate,
  endsOn: optionalDate,
  notes: optional(500),
});
type Values = z.infer<typeof schema>;

export const ROUNDING: Record<Agreement['roundingMethod'], string> = {
  up: 'Round up',
  nearest: 'Round to the nearest',
  down: 'Round down',
};

export const BASES: Record<Agreement['basis'], string> = {
  actual: 'Hours actually worked',
  scheduled: 'Hours scheduled',
};

const termFields: readonly Field[] = [
  {
    name: 'basis',
    label: 'Bill for',
    type: 'select',
    options: Object.entries(BASES).map(([value, label]) => ({ value, label })),
  },
  {
    name: 'rate',
    label: 'Rate per hour ($)',
    hint: 'Leave blank if it isn’t agreed yet. Drafts will show hours only.',
  },
  {
    name: 'minimumMinutes',
    label: 'Minimum minutes per visit',
    hint: 'For example, with 60, a 40-minute visit is billed as 60 minutes',
  },
  {
    name: 'roundingMinutes',
    label: 'Round to (minutes)',
    hint: 'Leave blank to bill the exact minutes',
  },
  {
    name: 'roundingMethod',
    label: 'Rounding',
    type: 'select',
    options: Object.entries(ROUNDING).map(([value, label]) => ({ value, label })),
    hint: 'With 15 minutes, a 52-minute visit is 60 rounded up, 45 to the nearest, 45 rounded down',
  },
  {
    name: 'taxPercent',
    label: 'Tax (%)',
    hint: 'Leave blank if none. Ask your accountant whether GST or PST applies to your services.',
  },
];

const dateFields: readonly Field[] = [
  { name: 'startsOn', label: 'Starts', type: 'date' },
  { name: 'endsOn', label: 'Ends', type: 'date', hint: 'Leave blank if ongoing' },
];
const notesField: Field = { name: 'notes', label: 'Notes', type: 'textarea' };
const fields: readonly Field[] = [...termFields, ...dateFields, notesField];

const numberOrNull = (text: string) => (text.trim() ? Number(text) : null);

function body(values: Values) {
  return {
    basis: values.basis,
    rateCents: toCents(values.rate),
    minimumMinutes: numberOrNull(values.minimumMinutes),
    roundingMinutes: numberOrNull(values.roundingMinutes),
    roundingMethod: values.roundingMethod,
    taxBasisPoints: values.taxPercent.trim() ? Math.round(Number(values.taxPercent) * 100) : null,
    startsOn: values.startsOn,
    endsOn: blankToNull(values.endsOn),
    notes: blankToNull(values.notes),
  };
}

function initial(agreement?: Agreement): Values {
  const text = (value: number | null | undefined) =>
    value === null || value === undefined ? '' : String(value);
  return {
    basis: agreement?.basis ?? 'actual',
    rate: centsToText(agreement?.rateCents ?? null),
    minimumMinutes: text(agreement?.minimumMinutes),
    roundingMinutes: text(agreement?.roundingMinutes),
    roundingMethod: agreement?.roundingMethod ?? 'up',
    taxPercent:
      agreement?.taxBasisPoints === null || !agreement
        ? ''
        : String(agreement.taxBasisPoints / 100),
    startsOn: agreement?.startsOn ?? '',
    endsOn: agreement?.endsOn ?? '',
    notes: agreement?.notes ?? '',
  };
}

/** One line in plain words: "$36.00/h on hours worked, 15-minute rounding, 5% tax". */
export function terms(agreement: Agreement): string {
  return [
    agreement.rateCents === null ? 'No rate yet' : `${moneyText(agreement.rateCents)}/h`,
    `on ${BASES[agreement.basis].toLowerCase()}`,
    agreement.minimumMinutes ? `${agreement.minimumMinutes}-minute minimum` : null,
    agreement.roundingMinutes
      ? `${ROUNDING[agreement.roundingMethod].toLowerCase()} to ${agreement.roundingMinutes} minutes`
      : null,
    agreement.taxBasisPoints ? `${agreement.taxBasisPoints / 100}% tax` : null,
  ]
    .filter(Boolean)
    .join(', ');
}

export const dates = (agreement: Agreement) =>
  `${formatDate(agreement.startsOn)} to ${agreement.endsOn ? formatDate(agreement.endsOn) : 'ongoing'}`;

export function AddAgreement({ clientId }: { clientId: string }) {
  return (
    <Can need={Permission.billing.agreements.update}>
      <div>
        <FormDialog
          title="Add billing agreement"
          description="What this client pays. A client can’t have two agreements covering the same dates."
          trigger={<Button variant="outline">Add agreement</Button>}
          schema={schema}
          fields={fields}
          initial={initial()}
          write={(values) => ({
            method: 'POST',
            path: `/clients/${clientId}/agreements`,
            body: body(values),
          })}
          done="Agreement added"
        />
      </div>
    </Can>
  );
}

export function EditAgreement({ agreement }: { agreement: Agreement }) {
  return (
    <Can need={Permission.billing.agreements.update}>
      <FormDialog
        title="Edit billing agreement"
        description="Fixes a mistake in this agreement. Once it covers past visits, its rate and rules can’t change here: use “Change from a date”."
        trigger={
          <Button
            variant="outline"
            size="small"
            aria-label={`Edit agreement from ${agreement.startsOn}`}
          >
            Edit
          </Button>
        }
        schema={schema}
        fields={fields}
        initial={initial(agreement)}
        write={(values) => ({
          method: 'PATCH',
          path: `/billing/agreements/${agreement.id}`,
          body: { ...body(values), version: agreement.version },
        })}
        done="Agreement saved"
      />
    </Can>
  );
}

const changeSchema = schema.omit({ startsOn: true, endsOn: true }).extend({
  effectiveFrom: requiredDate,
});

/** New terms from a date: this agreement ends the day before, earlier visits keep its terms. */
export function ChangeAgreement({ agreement }: { agreement: Agreement }) {
  const { startsOn: _starts, endsOn: _ends, ...rest } = initial(agreement);
  return (
    <Can need={Permission.billing.agreements.update}>
      <FormDialog
        title="Change from a date"
        description="This agreement ends the day before. Visits before that date keep the old terms, and both stay listed as the client’s rate history."
        trigger={
          <Button
            variant="outline"
            size="small"
            aria-label={`Change agreement from ${agreement.startsOn} from a date`}
          >
            Change from a date
          </Button>
        }
        schema={changeSchema}
        fields={[
          { name: 'effectiveFrom', label: 'New terms start', type: 'date' },
          ...termFields,
          notesField,
        ]}
        initial={{ ...rest, effectiveFrom: '' }}
        write={(values) => {
          const {
            startsOn: _s,
            endsOn: _e,
            ...terms
          } = body({
            ...values,
            startsOn: values.effectiveFrom,
            endsOn: '',
          });
          return {
            method: 'POST',
            path: `/billing/agreements/${agreement.id}/change`,
            body: { ...terms, effectiveFrom: values.effectiveFrom, version: agreement.version },
          };
        }}
        done="New terms saved"
      />
    </Can>
  );
}

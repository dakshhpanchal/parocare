'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ApiError } from '@parocare/api';
import {
  Alert,
  Button,
  CheckboxField,
  Dialog,
  SelectField,
  TextAreaField,
  TextField,
} from '@parocare/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { Controller, useForm, useWatch, type FieldValues } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';

import { useWrite, type Write } from './api';
import { useMounted, type Draft } from './draft';

type Option = { value: string; label: string };

export type Field = { name: string; label: string; hint?: string } & (
  | { type?: 'text' | 'email' | 'tel' | 'date' | 'time' | 'textarea' | 'checkbox' }
  | { type: 'select' | 'checks'; options: readonly Option[] }
);

type FormDialogProps<Values extends FieldValues> = {
  title: string;
  description?: string;
  trigger: ReactNode;
  /** The fields, or how to work them out from what is typed so far. */
  fields: readonly Field[] | ((values: Values) => readonly Field[]);
  schema: z.ZodType<Values, Values>;
  initial: Values;
  /** Turns the form's values into the request. */
  write: (values: Values) => Write;
  /** What to say once it is saved, or how to say it from what the server answered. */
  done: string | ((answer: unknown) => string);
  submit?: string;
  /** Shown above the fields, for example what the change will affect. */
  notice?: ReactNode;
  /** A refusal the person may overrule: the next save says so by adding `body`. */
  confirm?: { code: string; submit: string; body: Record<string, unknown> };
  /** Keeps typed text while a caregiver's record is hidden, and opens again with it. */
  draft?: Draft;
  /** Told what is typed, for pick lists that depend on it. */
  onValues?: (values: Values) => void;
};

type FormProps<Values extends FieldValues> = Omit<
  FormDialogProps<Values>,
  'title' | 'description' | 'trigger'
> & { close: () => void };

function Form<Values extends FieldValues>({
  fields,
  schema,
  initial,
  write,
  done,
  submit = 'Save',
  notice,
  confirm,
  draft,
  onValues,
  close,
}: FormProps<Values>) {
  const save = useWrite();
  const mounted = useMounted();
  const asking = save.error instanceof ApiError && save.error.code === confirm?.code;
  const form = useForm<FieldValues>({
    resolver: zodResolver(schema as z.ZodType<FieldValues, FieldValues>),
    defaultValues: (draft?.read() as Values | undefined) ?? initial,
  });
  const typed = useWatch({ control: form.control });
  const shown = typeof fields === 'function' ? fields(typed as Values) : fields;
  useEffect(() => {
    onValues?.(typed as Values);
  }, [onValues, typed]);
  const errorFor = (name: string) => form.formState.errors[name]?.message as string | undefined;

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onChange={() => {
        draft?.write(form.getValues());
        // Agreed to for what was typed then, not for what is typed now.
        if (asking) {
          save.reset();
        }
      }}
      onSubmit={form.handleSubmit(async (values) => {
        const typed = form.getValues();
        // Not a draft while it is being sent: bringing it back could send it twice.
        draft?.clear();
        try {
          const request = write(values as Values);
          const answer = await save.mutateAsync(
            asking
              ? { ...request, body: { ...(request.body as object), ...confirm?.body } }
              : request,
          );
          toast.success(typeof done === 'function' ? done(answer) : done);
          if (!draft || mounted.current) {
            close();
          }
        } catch (error) {
          // Shown from the mutation below, unless the form was hidden while it was sending.
          if (draft && draft.read() === undefined) {
            draft.write(typed);
          }
          if (draft && !mounted.current) {
            toast.error(`Not saved. ${(error as Error).message}`);
          }
        }
      })}
    >
      {notice}
      {save.error ? <Alert>{save.error.message}</Alert> : null}
      {shown.map((field) => {
        const { name, label, hint } = field;
        if (field.type === 'select') {
          return (
            <SelectField
              key={name}
              label={label}
              options={field.options}
              hint={hint}
              error={errorFor(name)}
              {...form.register(name)}
            />
          );
        }
        if (field.type === 'checks') {
          return (
            <Controller
              key={name}
              control={form.control}
              name={name}
              render={({ field: control }) => {
                const selected = (control.value ?? []) as string[];
                return (
                  <fieldset className="flex flex-col">
                    <legend className="text-sm font-medium">{label}</legend>
                    {field.options.length === 0 ? (
                      <p className="text-muted-foreground">Nothing to choose from yet</p>
                    ) : null}
                    {field.options.map((option) => (
                      <CheckboxField
                        key={option.value}
                        label={option.label}
                        checked={selected.includes(option.value)}
                        onChange={(event) =>
                          control.onChange(
                            event.target.checked
                              ? [...selected, option.value]
                              : selected.filter((value) => value !== option.value),
                          )
                        }
                      />
                    ))}
                  </fieldset>
                );
              }}
            />
          );
        }
        if (field.type === 'checkbox') {
          return <CheckboxField key={name} label={label} hint={hint} {...form.register(name)} />;
        }
        if (field.type === 'textarea') {
          return (
            <TextAreaField
              key={name}
              label={label}
              hint={hint}
              error={errorFor(name)}
              {...form.register(name)}
            />
          );
        }
        return (
          <TextField
            key={name}
            label={label}
            type={field.type ?? 'text'}
            {...(hint ? { hint } : {})}
            error={errorFor(name)}
            {...form.register(name)}
          />
        );
      })}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending}>
          {asking ? confirm?.submit : submit}
        </Button>
      </div>
    </form>
  );
}

/** A create or edit form in a dialog. Each opening starts from `initial`, or from a kept draft. */
export function FormDialog<Values extends FieldValues>({
  title,
  description,
  trigger,
  ...form
}: FormDialogProps<Values>) {
  const { draft } = form;
  const [open, setOpen] = useState(() => draft?.read() !== undefined);
  const change = (next: boolean) => {
    // Closing a form discards what was typed in it.
    if (!next) {
      draft?.clear();
    }
    setOpen(next);
  };
  return (
    <Dialog
      title={title}
      {...(description ? { description } : {})}
      trigger={trigger}
      open={open}
      onOpenChange={change}
    >
      <Form {...form} close={() => change(false)} />
    </Dialog>
  );
}

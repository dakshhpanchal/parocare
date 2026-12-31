'use client';

import { Can, Permission, useCan } from '@parocare/permissions';
import { Alert, Button, Dialog, Drawer, SelectField } from '@parocare/ui';
import { useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

import { useRecord, useWrite, type Data } from '../records/api';
import { FormDialog } from '../records/form-dialog';
import { Loaded } from '../records/query-state';
import { required } from '../records/values';
import { useSkills, type Skill } from './model';

type Impact = Data<'/api/v1/skills/{id}/merge-impact'>;

const schema = z.object({ name: required('a name', 100) });
const fields = [
  { name: 'name', label: 'Skill name', hint: 'For example Lifting or Dementia care' },
];

const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? '' : 's'}`;

function usage({ caregivers, clients }: Skill): string {
  return [
    caregivers === null ? null : count(caregivers, 'caregiver'),
    clients === null ? null : count(clients, 'client'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Two labels for one skill become one, after a look at everyone it touches. */
function MergeSkill({ skill, others }: { skill: Skill; others: readonly Skill[] }) {
  const [open, setOpen] = useState(false);
  const [into, setInto] = useState('');
  const impact = useRecord<Impact>(
    `/skills/${skill.id}/merge-impact?into=${into}`,
    open && into !== '',
  );
  const write = useWrite();
  const found = into ? impact.data : undefined;
  const change = (next: boolean) => {
    setOpen(next);
    setInto('');
    write.reset();
  };
  const merge = async (confirmed: Impact) => {
    try {
      await write.mutateAsync({
        method: 'POST',
        path: `/skills/${skill.id}/merge`,
        body: { intoId: into, confirmed: confirmed.token },
      });
      toast.success(`Merged into ${confirmed.into}`);
      change(false);
    } catch {
      // Shown in the dialog.
    }
  };
  return (
    <Dialog
      title={`Merge ${skill.name}`}
      description="For two names that mean the same skill"
      open={open}
      onOpenChange={change}
      trigger={
        <Button variant="ghost" size="small" aria-label={`Merge ${skill.name}`}>
          Merge
        </Button>
      }
    >
      <SelectField
        label="Merge into"
        value={into}
        onChange={(event) => {
          setInto(event.target.value);
          write.reset();
        }}
        options={[
          { value: '', label: 'Choose a skill' },
          ...others.map((other) => ({ value: other.id, label: other.name })),
        ]}
      />
      {into && impact.error ? <Alert>{impact.error.message}</Alert> : null}
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      {found ? (
        <section aria-label="What this changes" className="rounded-md border bg-muted p-3">
          <p>
            “{found.from}” becomes “{found.into}” for:
          </p>
          <p>Caregivers: {found.caregivers.join(', ') || 'none'}</p>
          <p>Clients who need it: {found.clients.join(', ') || 'none'}</p>
          <p className="text-muted-foreground">
            Everyone with either skill will then count for clients who need “{found.into}”. This
            can’t be undone.
          </p>
        </section>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => change(false)}>
          Cancel
        </Button>
        <Button
          disabled={!found || impact.isFetching}
          loading={write.isPending}
          onClick={() => found && void merge(found)}
        >
          Merge skills
        </Button>
      </div>
    </Dialog>
  );
}

function SkillActions({ skill, others }: { skill: Skill; others: readonly Skill[] }) {
  const write = useWrite();
  const remove = async () => {
    try {
      await write.mutateAsync({ method: 'DELETE', path: `/skills/${skill.id}` });
      toast.success('Skill removed');
    } catch (error) {
      toast.error((error as Error).message);
    }
  };
  return (
    <div className="flex">
      <FormDialog
        title="Rename skill"
        description="Changes how it is written everywhere it is used"
        trigger={
          <Button variant="ghost" size="small" aria-label={`Rename ${skill.name}`}>
            Rename
          </Button>
        }
        schema={schema}
        fields={fields}
        initial={{ name: skill.name }}
        write={(values) => ({
          method: 'PATCH',
          path: `/skills/${skill.id}`,
          body: { ...values, version: skill.version },
        })}
        done="Skill renamed"
      />
      {others.length > 0 ? <MergeSkill skill={skill} others={others} /> : null}
      {skill.caregivers === 0 && skill.clients === 0 ? (
        <Button
          variant="ghost"
          size="small"
          aria-label={`Remove ${skill.name}`}
          loading={write.isPending}
          onClick={() => void remove()}
        >
          Remove
        </Button>
      ) : null}
    </div>
  );
}

/** The skills caregivers can have and clients can need. */
export function SkillList() {
  const skills = useSkills();
  const mayPeople = useCan(Permission.caregivers.profiles.update);
  const mayNeeds = useCan(Permission.clients.requirements.update);
  return (
    <Drawer
      title="Skills"
      description="The skills caregivers can have and clients can need"
      trigger={<Button variant="outline">Skills</Button>}
    >
      <Loaded query={skills}>
        {(items) => (
          <ul aria-label="Skills" className="flex flex-col gap-2">
            {items.length === 0 ? <li className="text-muted-foreground">None yet</li> : null}
            {items.map((skill) => (
              <li key={skill.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {skill.name}
                  <span className="block text-xs text-muted-foreground">{usage(skill)}</span>
                </span>
                <Can need={Permission.agency.settings.update}>
                  <SkillActions
                    skill={skill}
                    others={items.filter((other) => other.id !== skill.id)}
                  />
                </Can>
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      {mayPeople || mayNeeds ? (
        <FormDialog
          title="Add skill"
          trigger={<Button>Add skill</Button>}
          schema={schema}
          fields={fields}
          initial={{ name: '' }}
          write={(values) => ({ method: 'POST', path: '/skills', body: values })}
          done="Skill added"
        />
      ) : null}
    </Drawer>
  );
}

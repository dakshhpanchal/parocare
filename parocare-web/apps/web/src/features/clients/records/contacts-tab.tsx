'use client';

import { Can, Permission } from '@parocare/permissions';
import { Alert, Button, DataTable, EmptyState } from '@parocare/ui';
import { z } from 'zod';

import { useRecord, useWrite } from '../../records/api';
import { FormDialog } from '../../records/form-dialog';
import { Loaded } from '../../records/query-state';
import {
  contactBody,
  contactFields,
  contactSchema,
  contactValues,
  primaryContactFields,
} from './forms';
import { confirmDuplicate, type Contact } from './model';

const removeSchema = z.object({ primaryId: z.string().min(1, 'Choose the new primary contact') });

/** Removing the primary contact when several others could take over. */
function ReplacePrimary({
  path,
  contact,
  others,
}: {
  path: string;
  contact: Contact;
  others: readonly Contact[];
}) {
  return (
    <FormDialog
      title={`Remove ${contact.name}`}
      description="This is the primary contact. Choose who takes over."
      trigger={
        <Button variant="ghost" size="small" aria-label={`Remove ${contact.name}`}>
          Remove
        </Button>
      }
      schema={removeSchema}
      initial={{ primaryId: '' }}
      fields={[
        {
          name: 'primaryId',
          label: 'New primary contact',
          type: 'select',
          options: [
            { value: '', label: 'Choose a contact' },
            ...others.map(({ id, name }) => ({ value: id, label: name })),
          ],
        },
      ]}
      write={({ primaryId }) => ({
        method: 'DELETE',
        path: `${path}/${contact.id}?primaryId=${primaryId}`,
      })}
      done="Contact removed"
      submit="Remove contact"
    />
  );
}

export function ContactsTab({ clientId }: { clientId: string }) {
  const path = `/clients/${clientId}/contacts`;
  const contacts = useRecord<Contact[]>(path);
  const remove = useWrite();

  return (
    <>
      <Can need={Permission.clients.contacts.create}>
        <div>
          <FormDialog
            title="Add contact"
            trigger={<Button variant="outline">Add contact</Button>}
            schema={contactSchema}
            fields={contactFields}
            initial={contactValues()}
            write={(values) => ({ method: 'POST', path, body: contactBody(values) })}
            confirm={confirmDuplicate('Add anyway')}
            done="Contact added"
          />
        </div>
      </Can>
      {remove.error ? <Alert>{remove.error.message}</Alert> : null}
      <Loaded query={contacts}>
        {(items) =>
          items.length === 0 ? (
            <EmptyState title="No contacts recorded" />
          ) : (
            <DataTable
              caption="Contacts"
              rows={items}
              rowKey={(contact) => contact.id}
              columns={[
                {
                  header: 'Name',
                  cell: (contact) => `${contact.name}${contact.isPrimary ? ' (primary)' : ''}`,
                },
                { header: 'Relationship', cell: (contact) => contact.relationship ?? '—' },
                { header: 'Phone', cell: (contact) => contact.phone ?? '—' },
                { header: 'Email', cell: (contact) => contact.email ?? '—' },
                {
                  header: 'Authority',
                  cell: (contact) =>
                    contact.canAuthorize ? (contact.authorityNote ?? 'Can decide') : 'None',
                },
                {
                  header: 'Actions',
                  cell: (contact) => (
                    <div className="flex gap-2">
                      <Can need={Permission.clients.contacts.update}>
                        <FormDialog
                          title="Edit contact"
                          trigger={
                            <Button
                              variant="outline"
                              size="small"
                              aria-label={`Edit ${contact.name}`}
                            >
                              Edit
                            </Button>
                          }
                          schema={contactSchema}
                          {...(contact.isPrimary
                            ? {
                                description:
                                  'The primary contact. To change that, make another contact the primary one.',
                                fields: primaryContactFields,
                              }
                            : { fields: contactFields })}
                          initial={contactValues(contact)}
                          write={(values) => ({
                            method: 'PATCH',
                            path: `${path}/${contact.id}`,
                            body: { ...contactBody(values), version: contact.version },
                          })}
                          confirm={confirmDuplicate('Save anyway')}
                          done="Contact saved"
                        />
                      </Can>
                      <Can need={Permission.clients.contacts.delete}>
                        {contact.isPrimary && items.length > 2 ? (
                          <ReplacePrimary
                            path={path}
                            contact={contact}
                            others={items.filter((item) => item.id !== contact.id)}
                          />
                        ) : (
                          <Button
                            variant="ghost"
                            size="small"
                            aria-label={`Remove ${contact.name}`}
                            onClick={() => {
                              const next =
                                contact.isPrimary && items.find((item) => item.id !== contact.id);
                              const then = next ? ` ${next.name} becomes the primary contact.` : '';
                              if (
                                window.confirm(`Remove ${contact.name} from this client?${then}`)
                              ) {
                                remove.mutate({ method: 'DELETE', path: `${path}/${contact.id}` });
                              }
                            }}
                          >
                            Remove
                          </Button>
                        )}
                      </Can>
                    </div>
                  ),
                },
              ]}
            />
          )
        }
      </Loaded>
    </>
  );
}

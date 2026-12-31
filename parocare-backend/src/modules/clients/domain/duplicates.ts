import { nameKey, phoneKey } from '../../../shared/text/keys.js';

/** What tells one client from another with the same name. */
export type ClientIdentity = {
  name: string;
  dateOfBirth: string | null;
  /** The phone numbers of their contacts. */
  phones: ReadonlyArray<string | null>;
};

const phoneKeys = ({ name, phones }: ClientIdentity) =>
  phones.flatMap((phone) => {
    const digits = phoneKey(phone);
    return digits ? [`${nameKey(name)}|phone:${digits}`] : [];
  });

/**
 * Two clients may be the same person when their names match and either their birth dates are
 * equal or one is blank, or a contact has the same phone number. They match when a probe key of
 * one is a stored key of the other.
 */
export const clientMatch = {
  stored(client: ClientIdentity): string[] {
    const name = nameKey(client.name);
    return [
      `${name}|any`,
      client.dateOfBirth ? `${name}|${client.dateOfBirth}` : `${name}|none`,
      ...phoneKeys(client),
    ];
  },
  probe(client: ClientIdentity): string[] {
    const name = nameKey(client.name);
    return [
      ...(client.dateOfBirth ? [`${name}|${client.dateOfBirth}`, `${name}|none`] : [`${name}|any`]),
      ...phoneKeys(client),
    ];
  },
};

/** Those of the clients that may be the same person. */
export function likelyDuplicates<T extends ClientIdentity>(
  client: ClientIdentity,
  others: readonly T[],
): T[] {
  const wanted = new Set(clientMatch.probe(client));
  return others.filter((other) => clientMatch.stored(other).some((key) => wanted.has(key)));
}

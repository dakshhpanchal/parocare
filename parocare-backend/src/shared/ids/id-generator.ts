export interface IdGenerator {
  uuid(): string;
}

export class SystemIdGenerator implements IdGenerator {
  uuid(): string {
    return crypto.randomUUID();
  }
}

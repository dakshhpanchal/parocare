export type Principal = {
  actorId: string;
  tenantId: string;
  permissions: readonly string[];
};

export type ActorContext = Principal & {
  requestId: string;
};

export const DEMO_REQUEST_STATUSES = ['new', 'contacted', 'closed'] as const;
export type DemoRequestStatus = (typeof DEMO_REQUEST_STATUSES)[number];

/** Agency sizes a visitor can pick on the website form. */
export const CAREGIVER_COUNTS = ['1-9', '10-30', '31-60', '60+'] as const;

export type DemoRequest = {
  id: string;
  name: string;
  email: string;
  organization: string;
  phone: string | null;
  caregiverCount: (typeof CAREGIVER_COUNTS)[number] | null;
  message: string | null;
  status: DemoRequestStatus;
  createdAt: Date;
  handledAt: Date | null;
  handledBy: string | null;
  version: number;
};

export type NewDemoRequest = Pick<
  DemoRequest,
  'name' | 'email' | 'organization' | 'phone' | 'caregiverCount' | 'message'
>;

export interface DemoRequestRepository {
  insert(request: DemoRequest): Promise<void>;
  list(query: {
    status?: DemoRequestStatus;
    page: number;
    limit: number;
  }): Promise<{ items: DemoRequest[]; totalItems: number }>;
  /** Applies the change only if the version still matches; returns null otherwise. */
  setStatus(
    id: string,
    expectedVersion: number,
    change: { status: DemoRequestStatus; handledAt: Date; handledBy: string },
  ): Promise<DemoRequest | null>;
  find(id: string): Promise<DemoRequest | null>;
}

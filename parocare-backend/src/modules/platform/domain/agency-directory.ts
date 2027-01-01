export type AgencyDirectoryQuery = {
  page: number;
  limit: number;
  search?: string | undefined;
  status?: 'active' | 'suspended' | undefined;
};

export type AgencyDirectoryEntry = {
  id: string;
  name: string;
  status: 'active' | 'suspended';
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type AgencyDirectoryDetails = AgencyDirectoryEntry & {
  updatedBy: string | null;
  timezone: string;
  province: string;
  /** The first owner, who was invited when the agency was made. */
  ownerName: string | null;
  ownerEmail: string | null;
  ownerStatus: 'invited' | 'active' | 'deactivated' | null;
  /** People with an account, not counting removed ones. */
  userCount: number;
};

export interface AgencyDirectoryRepository {
  list(
    query: AgencyDirectoryQuery,
  ): Promise<{ items: AgencyDirectoryEntry[]; totalItems: number }>;
  findById(id: string): Promise<AgencyDirectoryDetails | null>;
}

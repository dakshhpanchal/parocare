export type AgencyProvisioningCommand = {
  agencyName: string;
  ownerEmail: string;
  ownerName: string;
  timezone: string;
  province: string;
};

export type AgencyProvisioningResult = {
  agencyId: string;
  agencyName: string;
  status: 'active';
  ownerInvitationStatus: 'queued';
};

export interface AgencyProvisioner {
  createAgencyForOperator(
    input: AgencyProvisioningCommand,
    operatorId: string,
    requestId: string,
  ): Promise<AgencyProvisioningResult>;
}

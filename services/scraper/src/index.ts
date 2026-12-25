export class SyncNotImplemented extends Error {
  constructor(leagueUrl: string) {
    super(`Sync is not implemented for ${leagueUrl}`);
    this.name = "SyncNotImplemented";
  }
}

export function sync(leagueUrl: string): Promise<never> {
  return Promise.reject(new SyncNotImplemented(leagueUrl));
}

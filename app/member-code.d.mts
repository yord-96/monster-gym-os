export function findClientByMemberCode<T extends { memberCode: string }>(clients: T[], value: string): T | undefined;

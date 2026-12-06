export function findClientByMemberCode<T extends { accessCode: string }>(clients: T[], value: string): T | undefined;

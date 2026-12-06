// No partial phone/token matching: a short input must never identify someone else.
export function findClientByMemberCode(clients, value) {
  const code = String(value).trim();
  if (!/^\d{4}$/.test(code)) return undefined;
  return clients.find(client => client.accessCode === code);
}

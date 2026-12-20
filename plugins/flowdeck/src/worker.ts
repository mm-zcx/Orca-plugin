// Minimal Wave 1 (S1) typed worker skeleton for `orca plugin validate` and `orca plugin check`.
// Full runtime fusion (WorkRoute, Smart Routing, Migration, StatusBar, Notifications) lands in Wave 3 (S6).
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol.ts'

export async function activate(_orca: OrcaWorkerApi): Promise<void> {
  // Implemented in S6 (#118).
}

export async function deactivate(): Promise<void> {
  // Implemented in S6 (#118).
}

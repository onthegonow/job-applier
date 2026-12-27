import { defineTables } from '#pikku/db'

export const tables = defineTables({
  // Not used any more: updates are open to every copy. It stays so that no deploy drops a table.
  invite: {
    columns: {
      codeHash: { type: 'string(64)', primaryKey: true },
      channel: { type: 'string(8)', required: true },
      active: { type: 'boolean', required: true, default: true },
      createdAt: { type: 'timestamp', required: true },
      revokedAt: { type: 'timestamp' },
    },
  },
  // A version whose files are stored. It is offered to nobody until a channel points at it.
  release: {
    columns: {
      version: { type: 'string(32)', primaryKey: true },
      notes: { type: 'text', required: true },
      // RFC 3339, as the updater shows it.
      date: { type: 'string(40)', required: true },
      // Of the update archive, made with the updater key on the owner's Mac.
      signature: { type: 'text', required: true },
      sha256: { type: 'string(64)', required: true },
      // The source commit it was built from.
      commit: { type: 'string(64)', required: true },
      archiveKey: { type: 'text', required: true },
      imageKey: { type: 'text', required: true },
      createdAt: { type: 'timestamp', required: true },
    },
  },
  // The newest version each channel offers. It only moves forward.
  channel: {
    columns: {
      name: { type: 'string(8)', primaryKey: true },
      version: { references: 'release.version', required: true },
      movedAt: { type: 'timestamp', required: true },
    },
  },
  // A report a person sent from the app, kept whether or not it could be mailed.
  bugReport: {
    columns: {
      // Made by the app, so a report that arrives twice is kept once.
      id: { type: 'string(36)', primaryKey: true },
      body: { type: 'text', required: true },
      receivedMs: { type: 'integer', required: true },
      // waiting, sending, sent, or uncertain when nobody can tell whether it went out.
      mail: { type: 'string(16)', required: true },
      mailMs: { type: 'integer' },
    },
  },
})

import { defineTables } from '#pikku/db'

export const tables = defineTables({
  // One person's invite, kept under the hash of their code. Neither the code nor a name is stored.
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
})

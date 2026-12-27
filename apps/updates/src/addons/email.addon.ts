import { wireAddon } from '#pikku/addon'

// Pikku's SMTP add-on. Its one secret is EMAIL_SEND_CREDENTIALS; see docs/update-server.md.
wireAddon({ name: 'email', package: '@pikku/addon-email-send' })

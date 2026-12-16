import { existsSync } from 'node:fs'

for (const file of ['.env.local', 'passwords.env.local', '.env']) {
  if (existsSync(file)) process.loadEnvFile(file)
}

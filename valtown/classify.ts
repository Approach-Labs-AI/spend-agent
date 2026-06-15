// Spend Agent — Daily Classification Cron
// Thin wrapper around classify-engine.ts for Val Town's interval runner.
import { runClassification } from './classify-engine.ts'

export default async function () {
  const result = await runClassification()
  if (result.errors.length > 0) console.log('Classification errors:', result.errors.join('; '))
}

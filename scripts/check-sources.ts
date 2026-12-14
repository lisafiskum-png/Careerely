// Probes every configured job board (lib/engine/companies.ts) with the same
// request the engine makes, and prints the outcome per board:
//   npm run sources:check            (all boards)
//   npm run sources:check -- ashby   (one provider)
//   npm run sources:check -- --strict greenhouse:anthropic ashby:linear
// Read-only: no database access, no secrets. Run it from a machine that can
// reach boards-api.greenhouse.io, api.lever.co and api.ashbyhq.com.
import { COMPANY_BOARDS } from '../lib/engine/companies'
import { fetchBoard, SourceError } from '../lib/engine/sources'

const args = process.argv.slice(2)
const strict = args.includes('--strict')
const selectors = args.filter(arg => arg !== '--strict')
const matches = (board: (typeof COMPANY_BOARDS)[number], selector: string) =>
  board.provider === selector || `${board.provider}:${board.slug}` === selector
const unknown = selectors.filter(selector => !COMPANY_BOARDS.some(board => matches(board, selector)))
if (unknown.length) throw new Error(`Unknown source selector: ${unknown.join(', ')}`)
const boards = COMPANY_BOARDS.filter(board => !selectors.length || selectors.some(selector => matches(board, selector)))
const rows: { provider: string; slug: string; company: string; outcome: string; status: string; jobs: string }[] = []

for (let i = 0; i < boards.length; i += 6) {
  await Promise.all(
    boards.slice(i, i + 6).map(async board => {
      try {
        const jobs = await fetchBoard(board)
        rows.push({ ...board, outcome: 'ok', status: '200', jobs: String(jobs.length) })
      } catch (err) {
        if (err instanceof SourceError) rows.push({ ...board, outcome: err.kind, status: err.status === null ? '-' : String(err.status), jobs: '-' })
        else rows.push({ ...board, outcome: 'error', status: '-', jobs: (err as Error).message.slice(0, 60) })
      }
    }),
  )
}

rows.sort((a, b) => a.provider.localeCompare(b.provider) || a.outcome.localeCompare(b.outcome) || a.slug.localeCompare(b.slug))
console.table(rows)
const summary: Record<string, Record<string, number>> = {}
for (const r of rows) (summary[r.provider] ??= {})[r.outcome] = (summary[r.provider][r.outcome] ?? 0) + 1
console.log(JSON.stringify(summary, null, 2))
if (strict && rows.some(row => row.outcome !== 'ok')) process.exitCode = 1

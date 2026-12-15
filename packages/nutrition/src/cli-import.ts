import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { createDb, createMeiliClient, ensureMeiliIndexes, MEILI_INDEXES, products } from '@meal-plan/db'
import { parseOpenNutritionTsvRow, type NormalizedProductRecord } from './opennutrition'

/**
 * Bulk-imports an OpenNutrition Foods TSV file into PostgreSQL + Meilisearch in streaming batches.
 * Usage: bun run import:opennutrition /path/to/opennutrition_foods.tsv [--limit=50000]
 */
async function main() {
  const filePath = process.argv[2]
  if (!filePath) {
    console.error('Usage: bun run import:opennutrition <path-to-opennutrition_foods.tsv> [--limit=N]')
    process.exit(1)
  }
  const limitArg = process.argv.find((a) => a.startsWith('--limit='))
  const maxRows = limitArg ? Number(limitArg.split('=')[1]) : Infinity

  const { db, sql } = createDb()
  const meili = createMeiliClient()
  await ensureMeiliIndexes(meili).catch((err) => {
    console.warn('Meilisearch not reachable; continuing Postgres import only:', err instanceof Error ? err.message : err)
  })

  const rl = createInterface({ input: createReadStream(filePath, 'utf8'), crlfDelay: Infinity })
  let headers: string[] | null = null
  let batch: NormalizedProductRecord[] = []
  let imported = 0

  const flush = async () => {
    if (!batch.length) return
    const rows = batch
    batch = []
    await db
      .insert(products)
      .values(rows)
      .onConflictDoNothing({ target: products.externalId })

    try {
      await meili.index(MEILI_INDEXES.products).addDocuments(
        rows.map((r) => ({
          id: r.externalId.replace(/[^a-zA-Z0-9_-]/g, '_'),
          externalId: r.externalId,
          source: r.source,
          name: r.name,
          brand: r.brand,
          category: r.category,
          upc: r.upc,
          servingSizeText: r.servingSizeText,
          calories: r.calories,
          proteinG: r.proteinG,
          carbsG: r.carbsG,
          fatG: r.fatG,
          fiberG: r.fiberG,
          addedSugarG: r.addedSugarG,
          sodiumMg: r.sodiumMg,
          novaGroup: r.novaGroup,
          ingredientFlags: r.ingredientFlags,
          allergens: r.allergens,
          stores: [],
          verified: r.verified,
        })),
        { primaryKey: 'id' },
      )
    } catch {
      // Meilisearch indexing is best-effort during offline Postgres seeding
    }

    imported += rows.length
    if (imported % 5000 === 0) console.log(`Imported ${imported} OpenNutrition foods...`)
  }

  for await (const line of rl) {
    if (!headers) {
      headers = line.split('\t').map((h) => h.trim())
      continue
    }
    const parsed = parseOpenNutritionTsvRow(headers, line)
    if (parsed) batch.push(parsed)
    if (batch.length >= 500) await flush()
    if (imported + batch.length >= maxRows) break
  }
  await flush()

  console.log(`Done! Imported ${imported} foods from ${filePath}.`)
  await sql.end()
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}

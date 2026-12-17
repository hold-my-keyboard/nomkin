import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { sql as drizzleSql } from 'drizzle-orm'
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
    const inserted = await db
      .insert(products)
      .values(rows)
      .onConflictDoNothing({
        target: products.externalId,
        where: drizzleSql`household_id IS NULL AND external_id IS NOT NULL`,
      })
      .returning({ id: products.id, externalId: products.externalId })

    const idByExt = new Map(
      inserted
        .filter((r): r is { id: string; externalId: string } => Boolean(r.externalId))
        .map((r) => [r.externalId, r.id]),
    )

    try {
      const meiliDocs = rows
        .map((r) => {
          const pgId = idByExt.get(r.externalId)
          if (!pgId) return null
          return {
            id: pgId,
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
          }
        })
        .filter((d): d is NonNullable<typeof d> => d !== null)

      if (meiliDocs.length > 0) {
        await meili.index(MEILI_INDEXES.products).addDocuments(meiliDocs, { primaryKey: 'id' })
      }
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

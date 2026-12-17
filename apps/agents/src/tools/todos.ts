import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import {
  checklistItems,
  checklists,
  habitCompletions,
  habitDefinitions,
  householdMembers,
} from '@meal-plan/db'
import { computeChecklistProgress, computeStreakWithGrace } from '@meal-plan/domain'
import { isUuid, type InMemoryAgentStore } from '../db'
import { formatDateInTimeZone } from '../timezone'
import { getAppWideMemoryStore } from '../tools-app-wide'
import type { RegisteredTool, ToolExecutionContext } from './types'

interface MemHabit {
  id: string
  householdId: string
  memberId: string | null
  title: string
  category: string
  cadence: 'daily' | 'weekdays' | 'weekends' | 'weekly_target'
  xpValue: number
}

interface MemChecklist {
  id: string
  householdId: string
  memberId: string | null
  title: string
  kind: string
  items: Array<{ id: string; title: string; checked: boolean; xpValue: number }>
}

const todoMemStores = new WeakMap<
  InMemoryAgentStore,
  {
    habits: MemHabit[]
    completions: Array<{ habitId: string; memberId: string; completedDate: string }>
    checklists: MemChecklist[]
  }
>()

function getTodoMem(mem: InMemoryAgentStore) {
  let s = todoMemStores.get(mem)
  if (!s) {
    s = { habits: [], completions: [], checklists: [] }
    todoMemStores.set(mem, s)
  }
  return s
}

async function resolveMemberId(ctx: ToolExecutionContext, requested?: string): Promise<string> {
  const target = requested || ctx.memberId
  return await ctx.dbRuntime.runSafe(
    async (db) => {
      if (!isUuid(ctx.householdId)) return target ?? randomUUID()
      const rows = await db
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(eq(householdMembers.householdId, ctx.householdId))
      return rows.find((r) => r.id === target)?.id ?? rows[0]?.id ?? target ?? randomUUID()
    },
    () => {
      const mem = getAppWideMemoryStore(ctx.dbRuntime.memory)
      const members = [...mem.householdMembers.values()].filter((m) => m.householdId === ctx.householdId)
      return members.find((m) => m.id === target)?.id ?? members[0]?.id ?? target ?? 'member-default'
    },
  )
}

export const getHabitsTodayTool: RegisteredTool = {
  name: 'get_habits_today',
  requiresHouseholdId: true,
  description: 'List active habits, whether they are completed today, and current grace-day streaks.',
  parameters: {
    type: 'object',
    properties: {
      date: { type: 'string', description: 'Optional YYYY-MM-DD local date' },
      memberId: { type: 'string' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        memberId: z.string().optional(),
      })
      .parse(rawArgs ?? {})
    const today = args.date ?? formatDateInTimeZone(new Date(), ctx.timeZone)
    const memberId = await resolveMemberId(ctx, args.memberId)

    return await ctx.dbRuntime.runSafe<Record<string, unknown>>(
      async (db) => {
        if (!isUuid(ctx.householdId) || !isUuid(memberId)) throw new Error('UUID_REQUIRED')
        const defs = await db
          .select()
          .from(habitDefinitions)
          .where(
            and(
              eq(habitDefinitions.householdId, ctx.householdId),
              isNull(habitDefinitions.archivedAt),
              or(eq(habitDefinitions.memberId, memberId), eq(habitDefinitions.isFamilyShared, true)),
            ),
          )
          .orderBy(asc(habitDefinitions.sortOrder))
        const comps = await db
          .select()
          .from(habitCompletions)
          .where(and(eq(habitCompletions.householdId, ctx.householdId), eq(habitCompletions.memberId, memberId)))

        const list = defs.map((h) => {
          const dates = comps.filter((c) => c.habitId === h.id).map((c) => c.completedDate)
          const streak = computeStreakWithGrace({
            completedDates: dates,
            todayDate: today,
            cadence: h.cadence as MemHabit['cadence'],
          })
          return {
            id: h.id,
            title: h.title,
            category: h.category,
            completedToday: dates.includes(today),
            currentStreak: streak.currentStreak,
            xpValue: h.xpValue,
          }
        })
        return { ok: true, date: today, habits: list }
      },
      () => {
        const store = getTodoMem(ctx.dbRuntime.memory)
        const list = store.habits
          .filter((h) => h.householdId === ctx.householdId && (!h.memberId || h.memberId === memberId))
          .map((h) => {
            const dates = store.completions
              .filter((c) => c.habitId === h.id && c.memberId === memberId)
              .map((c) => c.completedDate)
            const streak = computeStreakWithGrace({ completedDates: dates, todayDate: today, cadence: h.cadence })
            return {
              id: h.id,
              title: h.title,
              category: h.category,
              completedToday: dates.includes(today),
              currentStreak: streak.currentStreak,
              xpValue: h.xpValue,
            }
          })
        return { ok: true, date: today, habits: list }
      },
    )
  },
}

export const completeHabitTool: RegisteredTool = {
  name: 'complete_habit',
  requiresHouseholdId: true,
  description: 'Mark a habit complete for today (matching by habitId or habitTitle, or creating it if requested).',
  parameters: {
    type: 'object',
    properties: {
      habitId: { type: 'string' },
      habitTitle: { type: 'string' },
      date: { type: 'string' },
      memberId: { type: 'string' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        habitId: z.string().optional(),
        habitTitle: z.string().optional(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        memberId: z.string().optional(),
      })
      .parse(rawArgs ?? {})
    const today = args.date ?? formatDateInTimeZone(new Date(), ctx.timeZone)
    const memberId = await resolveMemberId(ctx, args.memberId)

    return await ctx.dbRuntime.runSafe<Record<string, unknown>>(
      async (db) => {
        if (!isUuid(ctx.householdId) || !isUuid(memberId)) throw new Error('UUID_REQUIRED')
        const defs = await db
          .select()
          .from(habitDefinitions)
          .where(and(eq(habitDefinitions.householdId, ctx.householdId), isNull(habitDefinitions.archivedAt)))
        const needle = (args.habitTitle ?? '').trim().toLowerCase()
        let match = defs.find((d) => (args.habitId && d.id === args.habitId) || (needle && d.title.toLowerCase().includes(needle)))

        if (!match && needle) {
          const [created] = await db
            .insert(habitDefinitions)
            .values({
              householdId: ctx.householdId,
              memberId,
              title: args.habitTitle!.trim(),
            })
            .returning()
          match = created
        }

        if (!match) return { ok: false, error: 'Habit not found — provide habitId or habitTitle.' }

        await db
          .insert(habitCompletions)
          .values({
            habitId: match.id,
            householdId: ctx.householdId,
            memberId,
            completedDate: today,
            count: 1,
          })
          .onConflictDoNothing()

        return { ok: true, habitId: match.id, title: match.title, date: today, completed: true }
      },
      () => {
        const store = getTodoMem(ctx.dbRuntime.memory)
        const needle = (args.habitTitle ?? '').trim().toLowerCase()
        let match = store.habits.find(
          (h) => h.householdId === ctx.householdId && ((args.habitId && h.id === args.habitId) || (needle && h.title.toLowerCase().includes(needle))),
        )
        if (!match && needle) {
          match = {
            id: randomUUID(),
            householdId: ctx.householdId!,
            memberId,
            title: args.habitTitle!.trim(),
            category: 'custom',
            cadence: 'daily',
            xpValue: 15,
          }
          store.habits.push(match)
        }
        if (!match) return { ok: false, error: 'Habit not found' }
        if (!store.completions.some((c) => c.habitId === match!.id && c.memberId === memberId && c.completedDate === today)) {
          store.completions.push({ habitId: match.id, memberId, completedDate: today })
        }
        return { ok: true, habitId: match.id, title: match.title, date: today, completed: true }
      },
    )
  },
}

export const manageChecklistTool: RegisteredTool = {
  name: 'manage_checklist',
  requiresHouseholdId: true,
  description: 'List, create, add items to, toggle, or remove items on family checklists.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'create', 'add_item', 'toggle_item', 'delete_item'] },
      checklistId: { type: 'string' },
      title: { type: 'string' },
      kind: { type: 'string', enum: ['daily', 'prep', 'packing', 'chore', 'custom'] },
      items: { type: 'array', items: { type: 'string' } },
      itemId: { type: 'string' },
      itemTitle: { type: 'string' },
      checked: { type: 'boolean' },
      memberId: { type: 'string' },
    },
    required: ['action'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        action: z.enum(['list', 'create', 'add_item', 'toggle_item', 'delete_item']),
        checklistId: z.string().optional(),
        title: z.string().optional(),
        kind: z.enum(['daily', 'prep', 'packing', 'chore', 'custom']).default('daily'),
        items: z.array(z.string()).default([]),
        itemId: z.string().optional(),
        itemTitle: z.string().optional(),
        checked: z.boolean().default(true),
        memberId: z.string().optional(),
      })
      .parse(rawArgs)
    const memberId = await resolveMemberId(ctx, args.memberId)

    return await ctx.dbRuntime.runSafe<Record<string, unknown>>(
      async (db) => {
        if (!isUuid(ctx.householdId) || !isUuid(memberId)) throw new Error('UUID_REQUIRED')
        if (args.action === 'list') {
          const lists = await db
            .select()
            .from(checklists)
            .where(and(eq(checklists.householdId, ctx.householdId), isNull(checklists.archivedAt)))
          const out = []
          for (const l of lists.slice(0, 12)) {
            const its = await db
              .select()
              .from(checklistItems)
              .where(eq(checklistItems.checklistId, l.id))
              .orderBy(asc(checklistItems.sortOrder))
            out.push({ id: l.id, title: l.title, kind: l.kind, progress: computeChecklistProgress(its), items: its })
          }
          return { ok: true, checklists: out }
        }

        if (args.action === 'create') {
          const [created] = await db
            .insert(checklists)
            .values({
              householdId: ctx.householdId,
              memberId,
              title: args.title?.trim() || 'Daily Checklist',
              kind: args.kind,
            })
            .returning()
          if (created && args.items.length > 0) {
            await db.insert(checklistItems).values(
              args.items.map((title, idx) => ({ checklistId: created.id, title, sortOrder: idx })),
            )
          }
          return { ok: true, checklistId: created?.id, title: created?.title, itemCount: args.items.length }
        }

        if (!isUuid(args.checklistId)) return { ok: false, error: 'checklistId is required' }
        const [ownerList] = await db
          .select()
          .from(checklists)
          .where(and(eq(checklists.id, args.checklistId), eq(checklists.householdId, ctx.householdId)))
          .limit(1)
        if (!ownerList) return { ok: false, error: 'Checklist not found' }

        if (args.action === 'add_item') {
          if (!args.itemTitle?.trim()) return { ok: false, error: 'itemTitle is required' }
          const [item] = await db
            .insert(checklistItems)
            .values({ checklistId: ownerList.id, title: args.itemTitle.trim() })
            .returning()
          return { ok: true, item }
        }

        if (args.action === 'toggle_item') {
          if (!isUuid(args.itemId)) return { ok: false, error: 'itemId is required' }
          const [updated] = await db
            .update(checklistItems)
            .set({ checked: args.checked, checkedAt: args.checked ? new Date() : null })
            .where(and(eq(checklistItems.id, args.itemId), eq(checklistItems.checklistId, ownerList.id)))
            .returning()
          return updated ? { ok: true, item: updated } : { ok: false, error: 'Item not found' }
        }

        if (args.action === 'delete_item') {
          if (!isUuid(args.itemId)) return { ok: false, error: 'itemId is required' }
          await db
            .delete(checklistItems)
            .where(and(eq(checklistItems.id, args.itemId), eq(checklistItems.checklistId, ownerList.id)))
          return { ok: true, deletedId: args.itemId }
        }

        return { ok: false, error: 'Unsupported checklist action' }
      },
      () => {
        const store = getTodoMem(ctx.dbRuntime.memory)
        if (args.action === 'list') {
          return {
            ok: true,
            checklists: store.checklists
              .filter((c) => c.householdId === ctx.householdId)
              .map((c) => ({ ...c, progress: computeChecklistProgress(c.items) })),
          }
        }
        if (args.action === 'create') {
          const list: MemChecklist = {
            id: randomUUID(),
            householdId: ctx.householdId!,
            memberId,
            title: args.title?.trim() || 'Daily Checklist',
            kind: args.kind,
            items: args.items.map((t) => ({ id: randomUUID(), title: t, checked: false, xpValue: 10 })),
          }
          store.checklists.push(list)
          return { ok: true, checklistId: list.id, title: list.title, itemCount: list.items.length }
        }
        return { ok: false, error: 'Checklist action requires a valid checklistId' }
      },
    )
  },
}

export const createDailyRoutineTool: RegisteredTool = {
  name: 'create_daily_routine',
  requiresHouseholdId: true,
  description: 'Create a structured routine checklist + optional companion habit bundle for morning, evening, or prep.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      steps: { type: 'array', items: { type: 'string' } },
      kind: { type: 'string', enum: ['daily', 'prep', 'packing', 'chore', 'custom'] },
      memberId: { type: 'string' },
    },
    required: ['title', 'steps'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        title: z.string().min(1),
        steps: z.array(z.string().min(1)).min(1).max(20),
        kind: z.enum(['daily', 'prep', 'packing', 'chore', 'custom']).default('daily'),
        memberId: z.string().optional(),
      })
      .parse(rawArgs)
    return await manageChecklistTool.execute(
      {
        action: 'create',
        title: args.title,
        kind: args.kind,
        items: args.steps,
        memberId: args.memberId,
      },
      ctx,
    )
  },
}

export const TODO_TOOLS: Record<string, RegisteredTool> = {
  get_habits_today: getHabitsTodayTool,
  complete_habit: completeHabitTool,
  manage_checklist: manageChecklistTool,
  create_daily_routine: createDailyRoutineTool,
}

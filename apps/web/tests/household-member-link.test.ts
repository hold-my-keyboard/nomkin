import { describe, expect, spyOn, test } from 'bun:test'
import { householdMembers, users } from '@meal-plan/db'
import { bindPendingHouseholdMembers } from '../src/lib/server/auth'
import * as dbModule from '../src/lib/server/db'
import { PATCH as updateMember } from '../src/routes/api/household/members/[id]/+server'

const HOUSEHOLD_A = '11111111-1111-4111-8111-111111111111'
const HOUSEHOLD_B = '22222222-2222-4222-8222-222222222222'
const MEMBER_EDITED = '33333333-3333-4333-8333-333333333333'
const MEMBER_PENDING_2 = '44444444-4444-4444-8444-444444444444'
const MEMBER_PENDING_B = '55555555-5555-4555-8555-555555555555'
const USER_ADMIN = '66666666-6666-4666-8666-666666666666'
const USER_TARGET = '77777777-7777-4777-8777-777777777777'

const adminLocals: App.Locals = {
  user: {
    id: USER_ADMIN,
    email: 'admin@family.test',
    name: 'Admin',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HOUSEHOLD_A,
  householdRole: 'owner',
  isManagedProfile: false,
  sessionToken: 'test-session',
}

function makeExistingMember(overrides: Partial<typeof householdMembers.$inferSelect> = {}) {
  return {
    id: MEMBER_EDITED,
    householdId: HOUSEHOLD_A,
    userId: null,
    pendingEmail: null,
    displayName: 'Alex',
    role: 'adult' as const,
    isManagedProfile: false,
    birthYear: 1990,
    birthDate: null,
    sex: 'unspecified' as const,
    heightCm: 175,
    weightKg: 70,
    bodyFatPct: null,
    activityLevel: 'moderate' as const,
    goalKind: 'maintain' as const,
    dailyCalorieTarget: 2200,
    dailyProteinTargetG: 140,
    dailyCarbsTargetG: 230,
    dailyFatTargetG: 70,
    dailyFiberTargetG: 30,
    allergies: [],
    dislikes: [],
    medicalNotes: [],
    dietaryPreferences: [],
    diabetesProfileJson: null,
    dietaryInstructionsJson: {
      summary: 'Balanced adult targets.',
      rules: [],
      restrictions: [],
      preferences: [],
      targets: [],
      source: 'auto',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    archivedAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  }
}

describe('GH-14 prevent duplicate household member linking', () => {
  test('PATCH /api/household/members/[id] keeps pendingEmail when verified user already belongs to household', async () => {
    let capturedSet: Record<string, unknown> | null = null
    const existing = makeExistingMember()
    const fakeDb = {
      select() {
        return {
          from(table: unknown) {
            return {
              where() {
                return {
                  limit: async () => {
                    if (table === users) {
                      return [{ id: USER_TARGET, emailVerified: true }]
                    }
                    // First householdMembers select loads existing row; second checks alreadyInHousehold
                    if (selectCount++ === 0) return [existing]
                    return [{ id: 'existing-row-for-user' }]
                  },
                }
              },
            }
          },
        }
      },
      update() {
        return {
          set(vals: Record<string, unknown>) {
            capturedSet = vals
            return {
              where() {
                return {
                  returning: async () => [{ ...existing, ...vals }],
                }
              },
            }
          },
        }
      },
    }
    let selectCount = 0
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb as never)
    try {
      const res = await updateMember({
        locals: adminLocals,
        params: { id: MEMBER_EDITED },
        request: new Request(`http://localhost:5173/api/household/members/${MEMBER_EDITED}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pendingEmail: 'target@family.test' }),
        }),
      } as never)
      expect(res.status).toBe(200)
      expect(capturedSet).not.toBeNull()
      expect(capturedSet!.userId).toBeUndefined()
      expect(capturedSet!.pendingEmail).toBe('target@family.test')
    } finally {
      spy.mockRestore()
    }
  })

  test('PATCH /api/household/members/[id] links verified user when not already in household', async () => {
    let capturedSet: Record<string, unknown> | null = null
    const existing = makeExistingMember()
    let selectCount = 0
    const fakeDb = {
      select() {
        return {
          from(table: unknown) {
            return {
              where() {
                return {
                  limit: async () => {
                    if (table === users) {
                      return [{ id: USER_TARGET, emailVerified: true }]
                    }
                    if (selectCount++ === 0) return [existing]
                    return []
                  },
                }
              },
            }
          },
        }
      },
      update() {
        return {
          set(vals: Record<string, unknown>) {
            capturedSet = vals
            return {
              where() {
                return {
                  returning: async () => [{ ...existing, ...vals }],
                }
              },
            }
          },
        }
      },
    }
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb as never)
    try {
      const res = await updateMember({
        locals: adminLocals,
        params: { id: MEMBER_EDITED },
        request: new Request(`http://localhost:5173/api/household/members/${MEMBER_EDITED}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pendingEmail: 'target@family.test' }),
        }),
      } as never)
      expect(res.status).toBe(200)
      expect(capturedSet!.userId).toBe(USER_TARGET)
      expect(capturedSet!.pendingEmail).toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  test('bindPendingHouseholdMembers skips households user already belongs to and binds at most one row per household', async () => {
    const updatedIds: string[] = []
    const rowA1 = makeExistingMember({ id: MEMBER_EDITED, householdId: HOUSEHOLD_A, pendingEmail: 'target@family.test' })
    const rowB1 = makeExistingMember({ id: MEMBER_PENDING_2, householdId: HOUSEHOLD_B, pendingEmail: 'target@family.test' })
    const rowB2 = makeExistingMember({ id: MEMBER_PENDING_B, householdId: HOUSEHOLD_B, pendingEmail: 'target@family.test' })
    let callIdx = 0
    const fakeDb = {
      select() {
        return {
          from() {
            return {
              where() {
                const idx = callIdx++
                if (idx === 0) {
                  return Promise.resolve([{ householdId: HOUSEHOLD_A }])
                }
                return {
                  orderBy: async () => [rowA1, rowB1, rowB2],
                }
              },
            }
          },
        }
      },
      update() {
        return {
          set(vals: Record<string, unknown>) {
            return {
              where() {
                return {
                  returning: async () => {
                    const next = [rowA1, rowB1, rowB2].find((r) => !updatedIds.includes(r.id) && r.householdId === HOUSEHOLD_B)
                    if (!next) return []
                    updatedIds.push(next.id)
                    return [{ ...next, ...vals }]
                  },
                }
              },
            }
          },
        }
      },
    }
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb as never)
    try {
      const bound = await bindPendingHouseholdMembers({ id: USER_TARGET, email: 'target@family.test' })
      expect(bound.map((r) => r.id)).toEqual([MEMBER_PENDING_2])
    } finally {
      spy.mockRestore()
    }
  })
})

import { describe, expect, spyOn, test } from 'bun:test'
import { householdMembers, users } from '@meal-plan/db'
import { bindPendingHouseholdMembers } from '../src/lib/server/auth'
import * as dbModule from '../src/lib/server/db'
import { POST as addMember } from '../src/routes/api/household/members/+server'
import { POST as acceptPendingLink } from '../src/routes/api/household/pending-links/[memberId]/accept/+server'
import { POST as declinePendingLink } from '../src/routes/api/household/pending-links/[memberId]/decline/+server'

const HOUSEHOLD_A = '11111111-1111-4111-8111-111111111111'
const HOUSEHOLD_B = '22222222-2222-4222-8222-222222222222'
const MEMBER_ID = '33333333-3333-4333-8333-333333333333'
const MEMBER_B = '44444444-4444-4444-8444-444444444444'
const USER_ADMIN = '55555555-5555-4555-8555-555555555555'
const USER_INVITED = '66666666-6666-4666-8666-666666666666'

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

const invitedLocals: App.Locals = {
  user: {
    id: USER_INVITED,
    email: 'invited@family.test',
    name: 'Invited',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HOUSEHOLD_A,
  householdRole: 'owner',
  isManagedProfile: false,
  sessionToken: 'test-session-2',
}

describe('GH-15 explicit consent for household pending email links', () => {
  test('POST /api/household/members stores pendingEmail with userId=null even if account exists', async () => {
    let insertedValues: Record<string, unknown> | null = null
    let queriedUsers = false
    const fakeDb = {
      select() {
        return {
          from(table: unknown) {
            if (table === users) queriedUsers = true
            return {
              where() {
                return { limit: async () => [] }
              },
            }
          },
        }
      },
      insert() {
        return {
          values(vals: Record<string, unknown>) {
            insertedValues = vals
            return {
              returning: async () => [{ id: MEMBER_ID, ...vals }],
            }
          },
        }
      },
    }
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb as never)
    try {
      const res = await addMember({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household/members', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            displayName: 'Sam',
            role: 'adult',
            pendingEmail: 'Invited@Family.test',
          }),
        }),
      } as never)
      expect(res.status).toBe(201)
      expect(queriedUsers).toBe(false)
      expect(insertedValues!.userId).toBeNull()
      expect(insertedValues!.pendingEmail).toBe('invited@family.test')
    } finally {
      spy.mockRestore()
    }
  })

  test('bindPendingHouseholdMembers skips when 0 households match 2+ distinct pending households', async () => {
    let callIdx = 0
    const fakeDb = {
      select() {
        return {
          from() {
            return {
              where() {
                if (callIdx++ === 0) return Promise.resolve([])
                return {
                  orderBy: async () => [
                    { id: MEMBER_ID, householdId: HOUSEHOLD_A, pendingEmail: 'invited@family.test' },
                    { id: MEMBER_B, householdId: HOUSEHOLD_B, pendingEmail: 'invited@family.test' },
                  ],
                }
              },
            }
          },
        }
      },
      update() {
        throw new Error('should not auto-bind when multiple households match')
      },
    }
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb as never)
    try {
      const bound = await bindPendingHouseholdMembers({ id: USER_INVITED, email: 'invited@family.test' })
      expect(bound).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  test('acceptPendingLink binds verified user, returns 403 for unverified, 404 when missing, and 409 if already in household', async () => {
    const runAccept = async (opts: {
      emailVerified: boolean
      pendingRow: { id: string; householdId: string } | null
      alreadyInHousehold: boolean
    }) => {
      let memberSelectIdx = 0
      const tx = {
        select() {
          return {
            from(table: unknown) {
              return {
                where() {
                  return {
                    limit: async () => {
                      if (table === users) {
                        return [{ email: 'invited@family.test', emailVerified: opts.emailVerified }]
                      }
                      if (table === householdMembers) {
                        if (memberSelectIdx++ === 0) return opts.pendingRow ? [opts.pendingRow] : []
                        return opts.alreadyInHousehold ? [{ id: 'existing' }] : []
                      }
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
              return {
                where() {
                  return {
                    returning: async () => [{ id: MEMBER_ID, householdId: HOUSEHOLD_B, ...vals }],
                  }
                },
              }
            },
          }
        },
      }
      const spy = spyOn(dbModule, 'getDb').mockReturnValue({
        transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
      } as never)
      try {
        return await acceptPendingLink({
          locals: invitedLocals,
          params: { memberId: MEMBER_ID },
        } as never)
      } finally {
        spy.mockRestore()
      }
    }

    expect((await runAccept({ emailVerified: false, pendingRow: null, alreadyInHousehold: false })).status).toBe(403)
    expect((await runAccept({ emailVerified: true, pendingRow: null, alreadyInHousehold: false })).status).toBe(404)
    expect(
      (await runAccept({ emailVerified: true, pendingRow: { id: MEMBER_ID, householdId: HOUSEHOLD_B }, alreadyInHousehold: true })).status,
    ).toBe(409)
    const okRes = await runAccept({
      emailVerified: true,
      pendingRow: { id: MEMBER_ID, householdId: HOUSEHOLD_B },
      alreadyInHousehold: false,
    })
    expect(okRes.status).toBe(200)
    const okJson = (await okRes.json()) as { ok: boolean; householdId: string; member: { userId: string; pendingEmail: null } }
    expect(okJson.householdId).toBe(HOUSEHOLD_B)
    expect(okJson.member.userId).toBe(USER_INVITED)
    expect(okJson.member.pendingEmail).toBeNull()
  })

  test('declinePendingLink clears pendingEmail for verified user, returns 403 for unverified, and 404 when missing', async () => {
    const runDecline = async (opts: {
      emailVerified: boolean
      matched: boolean
    }): Promise<{ res: Response; updatedVals: Record<string, unknown> | undefined }> => {
      let updatedVals: Record<string, unknown> | undefined
      const spy = spyOn(dbModule, 'getDb').mockReturnValue({
        select() {
          return {
            from() {
              return {
                where() {
                  return {
                    limit: async () => [{ email: 'invited@family.test', emailVerified: opts.emailVerified }],
                  }
                },
              }
            },
          }
        },
        update() {
          return {
            set(vals: Record<string, unknown>) {
              updatedVals = vals
              return {
                where() {
                  return {
                    returning: async () => (opts.matched ? [{ id: MEMBER_ID }] : []),
                  }
                },
              }
            },
          }
        },
      } as never)
      try {
        const res = await declinePendingLink({
          locals: invitedLocals,
          params: { memberId: MEMBER_ID },
        } as never)
        return { res, updatedVals }
      } finally {
        spy.mockRestore()
      }
    }

    expect((await runDecline({ emailVerified: false, matched: true })).res.status).toBe(403)
    expect((await runDecline({ emailVerified: true, matched: false })).res.status).toBe(404)
    const ok = await runDecline({ emailVerified: true, matched: true })
    expect(ok.res.status).toBe(200)
    expect(ok.updatedVals!.pendingEmail).toBeNull()
  })
})

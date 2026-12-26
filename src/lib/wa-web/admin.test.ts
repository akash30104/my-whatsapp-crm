import { describe, expect, it } from 'vitest'
import { canManageNumber, nextNumberLabel } from './admin'

describe('canManageNumber', () => {
  const mine = { created_by: 'me' }
  const other = { created_by: 'someone' }

  it('lets agents manage only the numbers they linked', () => {
    expect(canManageNumber({ role: 'agent', userId: 'me' }, mine)).toBe(true)
    expect(canManageNumber({ role: 'agent', userId: 'me' }, other)).toBe(false)
    expect(canManageNumber({ role: 'agent', userId: 'me' }, { created_by: null })).toBe(false)
  })

  it('lets owners and admins manage every number, viewers none', () => {
    expect(canManageNumber({ role: 'owner', userId: 'me' }, other)).toBe(true)
    expect(canManageNumber({ role: 'admin', userId: 'me' }, other)).toBe(true)
    expect(canManageNumber({ role: 'viewer', userId: 'me' }, mine)).toBe(false)
  })
})

describe('nextNumberLabel', () => {
  it('never repeats a name after an older number was removed', () => {
    expect(nextNumberLabel('Number', ['Number 3'], 2)).toBe('Number 2')
    expect(nextNumberLabel('Number', ['Number 2', 'Number 3'], 3)).toBe('Number 4')
    expect(nextNumberLabel('Priya', [])).toBe('Priya 1')
  })
})

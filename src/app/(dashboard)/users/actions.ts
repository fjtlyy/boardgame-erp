'use server'

import { revalidatePath } from 'next/cache'

import {
  changeOwnPassword,
  createUserAccount,
  resetUserPassword,
  setUserActive,
  setUserRole,
  type AccountActionResult,
} from '@/server/users'

export async function createAccountAction(input: {
  username: string
  password: string
  role: string
}): Promise<AccountActionResult> {
  const res = await createUserAccount(input)
  if (res.ok) revalidatePath('/users')
  return res
}

export async function resetPasswordAction(
  targetId: string,
  newPassword: string,
): Promise<AccountActionResult> {
  const res = await resetUserPassword(targetId, newPassword)
  if (res.ok) revalidatePath('/users')
  return res
}

export async function setActiveAction(
  targetId: string,
  active: boolean,
): Promise<AccountActionResult> {
  const res = await setUserActive(targetId, active)
  if (res.ok) revalidatePath('/users')
  return res
}

export async function setRoleAction(
  targetId: string,
  role: string,
): Promise<AccountActionResult> {
  const res = await setUserRole(targetId, role)
  if (res.ok) revalidatePath('/users')
  return res
}

export async function changeOwnPasswordAction(input: {
  oldPassword: string
  newPassword: string
}): Promise<AccountActionResult> {
  return changeOwnPassword(input)
}

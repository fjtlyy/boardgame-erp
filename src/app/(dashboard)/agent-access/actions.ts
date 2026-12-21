'use server'

import { revalidatePath } from 'next/cache'

import {
  createAgentToken,
  decideAgentConfirmation,
  rotateAgentToken,
  setAgentTokenDisabled,
  type AgentAdminResult,
} from '@/server/agent-mcp'

export async function createAgentTokenAction(input: {
  name: string
  ownerUserId: string
  scopes: string[]
  expiresAt?: string | null
}): Promise<AgentAdminResult> {
  const res = await createAgentToken(input)
  if (res.ok) revalidatePath('/agent-access')
  return res
}

export async function setAgentTokenDisabledAction(
  tokenId: string,
  disabled: boolean,
): Promise<AgentAdminResult> {
  const res = await setAgentTokenDisabled(tokenId, disabled)
  if (res.ok) revalidatePath('/agent-access')
  return res
}

export async function rotateAgentTokenAction(tokenId: string): Promise<AgentAdminResult> {
  const res = await rotateAgentToken(tokenId)
  if (res.ok) revalidatePath('/agent-access')
  return res
}

export async function decideConfirmationAction(
  confirmationId: string,
  approve: boolean,
): Promise<AgentAdminResult> {
  const res = await decideAgentConfirmation(confirmationId, approve)
  revalidatePath('/agent-access')
  return res
}

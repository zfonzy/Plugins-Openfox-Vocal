const FILE_TOOLS: Record<string, string> = {
  read_file: 'je lis',
  write_file: "j'écris",
  edit_file: 'je modifie',
  apply_patch: "j'applique un correctif dans",
}

const SIMPLE_TOOLS: Record<string, string> = {
  run_command: 'je lance une commande',
  web_search: 'je cherche sur le web',
  web_fetch: 'je consulte une page web',
  call_sub_agent: 'je délègue à un sous-agent',
  session_metadata: 'je mets à jour le suivi',
  project_tasks: 'je mets à jour le tableau des tâches',
  dev_server: 'je manipule le serveur de développement',
  workspace: 'je change d’espace de travail',
  load_skill: 'je charge une compétence',
  ask_user: 'je pose une question',
}

const PAST_FORMS: Record<string, string> = {
  read_file: 'lu',
  write_file: 'écrit',
  edit_file: 'modifié',
  apply_patch: 'corrigé',
  run_command: 'lancé une commande',
  web_search: 'cherché sur le web',
  web_fetch: 'consulté une page',
  call_sub_agent: 'délégué à un sous-agent',
}

function basename(path: string): string {
  const parts = path.split('/')
  return parts[parts.length - 1] ?? path
}

export function describeToolCall(toolName: string, args: Record<string, unknown> = {}): string {
  const normalized = toolName.trim()
  const fileTool = FILE_TOOLS[normalized]
  if (fileTool) {
    const path = args.path ?? args.filePath ?? args.file ?? args.target
    if (typeof path === 'string' && path.trim()) {
      return `${fileTool} ${basename(path.trim())}`
    }
    return fileTool
  }
  const simple = SIMPLE_TOOLS[normalized]
  if (simple) {
    if (normalized === 'run_command' && typeof args.command === 'string') {
      const command = args.command.trim().split(/\s+/).slice(0, 3).join(' ')
      return command ? `${simple} : ${command}` : simple
    }
    return simple
  }
  return `j’utilise ${normalized.replace(/_/g, ' ')}`
}

export function describeToolCallPast(toolName: string, args: Record<string, unknown> = {}): string {
  const past = PAST_FORMS[toolName.trim()]
  if (!past) return ''
  const path = args.path ?? args.filePath ?? args.file ?? args.target
  if (typeof path === 'string' && path.trim() && past !== 'lancé une commande') {
    return `j’ai ${past} ${basename(path.trim())}`
  }
  return `j’ai ${past}`
}

export function buildProgressLine(payloadData: Record<string, unknown> | undefined): string | null {
  if (!payloadData) return null
  const candidate =
    (payloadData.toolName as string | undefined) ??
    (payloadData.name as string | undefined) ??
    (payloadData.tool as string | undefined) ??
    ((payloadData.toolCall as Record<string, unknown> | undefined)?.name as string | undefined)
  if (!candidate || typeof candidate !== 'string') return null
  const rawArgs =
    (payloadData.args as Record<string, unknown> | undefined) ??
    (payloadData.arguments as Record<string, unknown> | undefined) ??
    ((payloadData.toolCall as Record<string, unknown> | undefined)?.arguments as Record<string, unknown> | undefined) ??
    {}
  const args = typeof rawArgs === 'string' ? safeParse(rawArgs) : rawArgs
  return describeToolCall(candidate, args ?? {})
}

function safeParse(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function canSpeakProgress(pluginEnabled: boolean, progressNotes: boolean, ttsEnabled: boolean): boolean {
  return pluginEnabled && progressNotes && ttsEnabled
}

export function progressPhrase(line: string): string {
  const cleaned = line.replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.endsWith('.') ? cleaned : `${cleaned}.`
}

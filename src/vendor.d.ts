declare module 'to-snake-case' {
  export default function toSnakeCase(value: string): string
}

declare module 'crawler-user-agents' {
  const agents: Array<{ pattern: string }>
  export default agents
}

declare module '*.css'

import { withPayload } from '@payloadcms/next/withPayload'

export default withPayload({
  agentRules: false,
  experimental: { agentUpgrade: false },
  webpack(config) {
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
    }
    return config
  },
})

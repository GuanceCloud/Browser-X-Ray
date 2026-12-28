import { readFileSync } from 'node:fs'
import OSS from 'ali-oss'
import { createRequire } from 'node:module'

const { version } = createRequire(import.meta.url)('../manifest.json')
const env = process.env
if (env.GITLAB_CI !== 'true' || env.CI_COMMIT_REF_PROTECTED !== 'true' ||
    env.CI_COMMIT_TAG !== 'release-v' + version || env.CI_DEBUG_TRACE === 'true') {
  throw new Error('Expected a protected release tag matching manifest.json')
}
for (const key of ['OSS_REGION', 'OSS_BUCKET', 'OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET']) {
  if (!env[key]?.trim()) throw new Error('Missing ' + key)
}
const client = new OSS({
  secure: true, region: env.OSS_REGION, bucket: env.OSS_BUCKET,
  accessKeyId: env.OSS_ACCESS_KEY_ID, accessKeySecret: env.OSS_ACCESS_KEY_SECRET
})
const files = ['Browser-X-Ray.zip', 'Browser-X-Ray.zip.sha256']
for (const directory of ['v' + version, 'latest']) {
  for (const file of files) {
    const key = 'browser-x-ray/' + directory + '/' + file
    const content = readFileSync('dist/' + file)
    try {
      await client.put(key, content, {
        mime: file.endsWith('.zip') ? 'application/zip' : 'text/plain',
        headers: { 'Cache-Control': directory === 'latest' ? 'no-cache' : 'public, max-age=31536000, immutable' }
      })
    } catch (error) {
      throw new Error(`OSS upload failed for ${key} (${error.status || 'network'} / ${error.code || 'unknown'})`)
    }
    console.log('Uploaded', key)
  }
}

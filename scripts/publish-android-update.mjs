import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const gradleFile = readFileSync(path.join(root, 'android/app/build.gradle.kts'), 'utf8')
const versionCodeMatch = /versionCode\s*=\s*(\d+)/.exec(gradleFile)
const versionNameMatch = /versionName\s*=\s*"([^"]+)"/.exec(gradleFile)
if (!versionCodeMatch || !versionNameMatch) {
  process.stderr.write('无法从 android/app/build.gradle.kts 读取版本号\n')
  process.exit(1)
}
const versionCode = Number(versionCodeMatch[1])
const versionName = versionNameMatch[1]

const apkSource =
  process.env.APK_PATH || path.join(root, 'android/app/build/outputs/apk/debug/app-debug.apk')
if (!existsSync(apkSource)) {
  process.stderr.write(`APK 不存在：${apkSource}，请先运行 pnpm android:build\n`)
  process.exit(1)
}

const updatesDir = path.join(root, 'updates')
const apkDir = path.join(updatesDir, 'apks')
mkdirSync(apkDir, { recursive: true })
const apkName = `chat-demo-android-${String(versionCode)}.apk`
const apkTarget = path.join(apkDir, apkName)
copyFileSync(apkSource, apkTarget)

const hash = createHash('sha256').update(readFileSync(apkTarget)).digest('hex')
const manifest = {
  versionCode,
  versionName,
  apkUrl: `/downloads/${apkName}`,
  sha256: hash,
  size: statSync(apkTarget).size,
  notes: process.env.UPDATE_NOTES || `v${versionName} (${String(versionCode)})`,
  publishedAt: new Date().toISOString(),
}
writeFileSync(path.join(updatesDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
process.stdout.write(
  `已发布 ${apkName}（versionCode ${String(versionCode)}，${String(manifest.size)} 字节）\n`
)

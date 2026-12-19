import { spawnSync } from 'node:child_process'

const gradle = process.env.GRADLE || 'gradle'
const result = spawnSync(gradle, ['-p', 'android', ...process.argv.slice(2)], {
  stdio: 'inherit',
})

if (result.error) {
  process.stderr.write(`无法执行 Gradle（${gradle}）：${result.error.message}\n`)
  process.stderr.write('请安装 Gradle 或通过 GRADLE 环境变量指定可执行文件路径。\n')
  process.exit(1)
}

process.exit(result.status ?? 1)

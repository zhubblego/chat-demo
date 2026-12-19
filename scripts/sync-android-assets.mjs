import { cpSync, existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const target = path.join(root, 'android/app/src/main/assets/www')

if (!existsSync(path.join(dist, 'index.html'))) {
  process.stderr.write('dist/index.html 不存在，请先运行 pnpm build\n')
  process.exit(1)
}

rmSync(target, { recursive: true, force: true })
cpSync(dist, target, { recursive: true })
process.stdout.write(`已同步静态资源到 ${path.relative(root, target)}\n`)

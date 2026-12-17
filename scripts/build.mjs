import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// 脚本放在 scripts/ 下，统一切到仓库根目录，下面的相对路径才与调用位置无关。
process.chdir(fileURLToPath(new URL("..", import.meta.url)));

const BUNDLE = "dist/main.js";

/**
 * 通过 esbuild 命令行构建，把 stdout 交给 Node 写文件。
 * 当前 Windows 策略会拒绝 esbuild.exe 自己打开输出文件，但允许它写继承的 stdout。
 */
function runEsbuild() {
  const cli = fileURLToPath(
    new URL("../node_modules/esbuild/bin/esbuild", import.meta.url),
  );
  const args = [
    cli,
    "src/index.ts",
    "--bundle",
    "--platform=browser",
    "--format=esm",
    "--target=es2020",
    "--charset=utf8",
    "--external:@plugscape/sdk",
    "--legal-comments=none",
    "--log-level=warning",
  ];
  const result = spawnSync(process.execPath, args, {
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`esbuild 退出码 ${result.status ?? "未知"}`);
  }
  if (!result.stdout || result.stdout.length === 0) {
    throw new Error("esbuild 没有输出构建结果");
  }
  return result.stdout;
}

const bundle = runEsbuild();
await mkdir("dist", { recursive: true });
await writeFile(BUNDLE, bundle);

await Promise.all([
  copyFile("plugin.json", "dist/plugin.json"),
  copyFile("LICENSE", "dist/LICENSE"),
]);

if (!existsSync(BUNDLE)) {
  throw new Error(`缺少构建产物 ${BUNDLE}`);
}

const manifest = JSON.parse(await readFile("dist/plugin.json", "utf8"));
const entry = manifest.entry ?? "main.js";
if (!existsSync(`dist/${entry}`)) {
  throw new Error(`清单入口 dist/${entry} 不存在`);
}

const size = (await readFile(BUNDLE)).byteLength;
console.log(`已构建 ${BUNDLE}（${size} 字节），插件版本 ${manifest.version}`);

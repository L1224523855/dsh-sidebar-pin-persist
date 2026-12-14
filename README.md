# dsh-sidebar-pin-persist

让 DSH 左侧栏的「取消固定」长久生效——重启后仍保持你固定/取消固定的选择，而不是每次重置。

## 问题

侧栏面板行悬停时出现的「从左侧栏取消固定」把面板移到 **更多** 菜单里。这个选择保存在
`ui-sidebar` 的 `panel-pins.ts` 里，而它是一份**纯内存** store：

```ts
// packages/client/ui-sidebar/src/client/panel-pins.ts
export function createPanelPins(): PanelPins {
  const store = createSnapshotStore({ unpinned: NO_PANELS })
  ...
}
```

官方 README 也写明了这个限制：「固定选择仅保存在所属区域的内存中；插件重新加载后恢复默认值。」
所以每次重启 DSH，取消固定的面板都会回到侧栏。

## 做法

这是一个**插件**，不修改宿主本体：不碰 `app.asar`，不改 `ui-sidebar` 的任何文件。

浏览器半侧（`client.js`）在激活时，通过公开的 slot 注册表拿到 `sidebar` 槽的注册条目，
把它的组件包一层，只替换两个承载固定状态的 props：

| prop | 原行为 | 现在 |
|------|--------|------|
| `useEntryPins` | 读内存 store | 读 `localStorage` 恢复的列表 |
| `setPinned` | 写内存 store | 写 `localStorage` 并通知订阅者 |

为什么包组件而不是替换条目的 `inject` 面：渲染器会缓存一个条目的 inject 结果（首次渲染即固定），
而 `entry.component` 每次渲染都会重新读取。包组件因此不受激活时机影响。

## 行为

- 取消固定后立刻写入 `localStorage`，重启后恢复。
- 重新固定同样持久化。
- **Plugins** 面板是固定席位，永远无法被取消固定，也不会被写入。
- 存储损坏（非 JSON、类型不对、含固定席位）时安全退化为「全部固定」，不会崩。
- 写入失败（配额、隐私模式）不会打断点击，内存里的列表照常更新。
- 侧栏稍后才注册（插件重载、HMR）也能被包上；重复通知不会重复包裹。
- 卸载插件后停止包裹，存储里的数据保留。

存储键：`dsh.sidebar.pins.v1`，值为未固定面板 id 的 JSON 数组。

## 安装

**安装后重启 DSH**，然后取消固定任意面板再重启验证。

### 1. 从 GitHub 安装（推荐）

直接从仓库安装，始终拿到最新提交：

```powershell
dsh plugin --profile desktop add github:L1224523855/dsh-sidebar-pin-persist
```

锁定到某个提交或标签，在仓库地址后加 `#<ref>`：

```powershell
dsh plugin --profile desktop add github:L1224523855/dsh-sidebar-pin-persist#v0.1.0
```

### 2. 从本地目录安装

适合自己改代码、或离线环境：

```powershell
git clone https://github.com/L1224523855/dsh-sidebar-pin-persist.git
dsh plugin --profile desktop add file:D:\path\to\dsh-sidebar-pin-persist
```

### 3. 从 npm 安装

包已按 npm 规范准备好（`publishConfig.access=public`、`files` 白名单、无 `private` 字段，
`npm pack --dry-run` 已核对产物只含 6 个必要文件），**但尚未发布到 registry**。
发布后即可用：

```powershell
dsh plugin --profile desktop add dsh-sidebar-pin-persist
```

维护者发布命令：

```powershell
npm publish
```

包内 `cordis.patch.yml` 声明了 `insert` 行，安装后都会自动挂载，不需要手改 profile 的 patch 文件。

### 卸载

```powershell
dsh plugin --profile desktop remove dsh-sidebar-pin-persist
```

卸载后已保存的固定状态仍留在 `localStorage` 里；重新安装会继续沿用。

## 验证

```powershell
node test/acceptance.mjs   # 19 项：持久化、重启恢复、固定席位、损坏数据、失败写入、包裹幂等
node test/manifest.mjs .   # 清单 / patch YAML / bundle 协议形状
```

测试把真实的 `client.js` 喂给一个仿真的客户端运行时（模块加载器、slot 注册表、React、localStorage），
并模拟「重启」——同一份存储、全新的模块实例。仿真的注册表与真实 `SlotCore` 一致：条目变更通知在微任务里批量触发。

## 已知限制

- 固定状态是**按浏览器**保存的，不是按账号同步；换浏览器或清缓存会回到默认。
- 依赖 `ui-sidebar` 通过公开 slot 注册表暴露条目，以及 `sidebar` 组件接收 `useEntryPins` / `setPinned` 两个 prop。
  宿主若重命名这两个 prop，本插件会静默失效（侧栏照常工作，只是不再持久化）。
- 宿主自带的 `panel-pins.ts` 内存 store 被旁路：侧栏内部读写走本插件。其他插件目前不消费该 store，故无冲突。
- 适配的 DSH 版本范围：`>=0.3.0-rc.1 <0.4.0`（见 `package.json` 的 `dsh.engines`）。

## 许可证

MIT

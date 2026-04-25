# State Management Conventions

## 项目中 globalState 和 workspaceState 的使用约定

本文档描述了 Kilo Code 项目中状态管理的核心约定和最佳实践。

---

## 1. 架构分层

项目使用 **ContextProxy 模式** 来统一管理状态：

- **核心文件**: `src/core/config/ContextProxy.ts`
- **职责**: 封装 VS Code 的 `globalState` 和 `secrets`，提供类型安全的状态管理

---

## 2. GlobalState 使用约定

### 2.1 主要用途（跨工作区共享）

存储用户级别的全局设置，包括：

- API 配置 (`apiProvider`, `apiKey` 等)
- 用户偏好设置 (`mode`, `customModes`, `customInstructions`)
- 任务历史 (`taskHistory`)
- 浏览器设置 (`browserViewportSize`, `remoteBrowserEnabled`)
- 自动批准设置 (`autoApprovalEnabled`, `allowedCommands`)

### 2.2 访问方式

```typescript
// 通过 ContextProxy 访问（推荐）
const proxy = ContextProxy.instance
const value = proxy.getGlobalState("key")
await proxy.updateGlobalState("key", value)

// 直接访问（不推荐，仅用于特定场景）
context.globalState.get("key")
await context.globalState.update("key", value)
```

### 2.3 类型定义

所有 globalState 的键都定义在 `packages/types/src/global-settings.ts`:

- `GlobalState` 类型
- `GLOBAL_STATE_KEYS` 常量数组

---

## 3. WorkspaceState 使用约定

### 3.1 主要用途（工作区级别）

存储特定于当前工作区的状态，项目中**极少使用**，目前仅用于：

- `localRulesToggles` - 工作区本地的规则开关状态

### 3.2 访问方式

```typescript
// 通过 ContextProxy 的方法（Kilo Code 新增）
await proxy.updateWorkspaceState(context, "key", value)
const value = await proxy.getWorkspaceState(context, "key")

// 直接访问
context.workspaceState.get("key")
await context.workspaceState.update("key", value)
```

---

## 4. 关键约定总结

| 特性         | GlobalState                    | WorkspaceState               |
| ------------ | ------------------------------ | ---------------------------- |
| **数据范围** | 跨所有工作区共享               | 仅当前工作区有效             |
| **使用频率** | **高频** - 几乎所有配置        | **低频** - 仅工作区特定设置  |
| **类型安全** | 完整（通过 GlobalState 类型）  | 无特定类型定义               |
| **访问方式** | 通过 ContextProxy              | 直接访问或 ContextProxy 方法 |
| **缓存机制** | ContextProxy 内部有 stateCache | 无缓存                       |

---

## 5. Webview 通信

Webview 端通过消息机制更新 globalState：

- **文件**: `webview-ui/src/utils/globalStateHelpers.ts`
- **方式**: 发送 `updateGlobalState` 消息到 extension host

---

## 6. 最佳实践

### 6.1 优先使用 ContextProxy

所有 globalState 操作应通过 `ContextProxy` 进行，以获得类型安全和缓存优势。

### 6.2 区分使用场景

- **用户级设置** → `globalState`
- **工作区特定设置** → `workspaceState`

### 6.3 敏感信息存储

API Keys 等敏感信息应使用 `context.secrets` 而非 state。

### 6.4 类型定义

新增 globalState 键时，必须在 `global-settings.ts` 中添加对应的 schema 定义。

---

## 7. 代码示例

```typescript
// 获取 globalState
const mode = proxy.getGlobalState("mode", "code") // 带默认值

// 更新 globalState
await proxy.updateGlobalState("mode", "architect")

// 获取 workspaceState（工作区级别）
const localToggles = await proxy.getWorkspaceState(context, "localRulesToggles")

// 更新 workspaceState
await proxy.updateWorkspaceState(context, "localRulesToggles", { rule1: true })
```

---

## 8. 相关文件

- `src/core/config/ContextProxy.ts` - 状态管理核心类
- `packages/types/src/global-settings.ts` - 全局设置类型定义
- `webview-ui/src/utils/globalStateHelpers.ts` - Webview 状态更新辅助函数

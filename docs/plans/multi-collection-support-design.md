# 多向量库 Collection 选择功能开发计划

## 一、需求概述

支持在同一个 Qdrant 服务下，让用户按项目自由选择多个 collections 参与代码检索。

### 核心功能

1. 获取可用向量库列表（调用 Qdrant `/collections` 接口）
2. 项目级配置：每个项目独立配置要启用的 collections
3. 检索时合并查询：同时向所有已勾选的 collections 发起检索并合并结果
4. 当前项目的索引本质上也是一个 collection，与其他 collection 在配置层面平等

## 二、系统架构设计

### 2.1 整体架构图

```mermaid
flowchart TB
    subgraph UI[Webview UI]
        CS[CollectionSelector 组件]
        SV[SettingsView 设置页面]
    end

    subgraph Extension[Extension Host]
        CM[CodeIndexConfigManager]
        QM[QdrantCollectionManager]
        SS[CodeIndexSearchService]
        QVS[QdrantVectorStore]
    end

    subgraph Qdrant[Qdrant Server]
        API[/collections API/]
        C1[(collection-1)]
        C2[(collection-2)]
        C3[(collection-3)]
    end

    CS <-->|postMessage| CM
    SV <-->|postMessage| CM
    CM --> QM
    QM --> API
    SS --> QVS
    QVS --> C1
    QVS --> C2
    QVS --> C3
```

### 2.2 数据流图

```mermaid
sequenceDiagram
    participant User
    participant UI as CollectionSelector UI
    participant Ext as Extension Host
    participant QM as QdrantCollectionManager
    participant Qdrant as Qdrant Server

    User->>UI: 打开设置页面
    UI->>Ext: 请求可用 collections
    Ext->>QM: getAvailableCollections()
    QM->>Qdrant: GET /collections
    Qdrant-->>QM: collections list
    QM-->>Ext: CollectionInfo[]
    Ext-->>UI: 返回列表
    UI->>User: 显示复选框列表

    User->>UI: 勾选/取消 collection
    UI->>Ext: updateEnabledCollections([...])
    Ext->>Ext: 保存到 workspaceState
    Ext-->>UI: 确认保存
```

## 三、详细设计方案

### 3.1 类型定义扩展

#### 3.1.1 packages/types/src/codebase-index.ts

```typescript
// 新增：Collection 信息类型
export interface QdrantCollectionInfo {
	name: string
	points_count: number
	vector_size: number
	isCurrentProject: boolean // 标记是否是当前项目的 collection
}

// 扩展配置类型
export const codebaseIndexConfigSchema = z.object({
	// ... 现有字段

	// 新增：启用的 collections 列表（存储在 workspaceState 中）
	codebaseIndexEnabledCollections: z.array(z.string()).optional(),
})
```

#### 3.1.2 新增接口定义 src/services/code-index/interfaces/collection-manager.ts

```typescript
export interface IQdrantCollectionManager {
	/**
	 * 获取 Qdrant 服务中所有可用的 collections
	 */
	getAvailableCollections(): Promise<QdrantCollectionInfo[]>

	/**
	 * 获取当前项目已启用的 collections
	 */
	getEnabledCollections(): string[]

	/**
	 * 设置当前项目启用的 collections
	 */
	setEnabledCollections(collections: string[]): Promise<void>

	/**
	 * 验证 collection 是否存在且可用
	 */
	validateCollection(name: string): Promise<boolean>
}
```

### 3.2 后端服务设计

#### 3.2.1 新建 QdrantCollectionManager 类

位置：`src/services/code-index/collection-manager.ts`

职责：

- 与 Qdrant 服务通信，获取 collections 列表
- 管理当前项目的 enabled collections 配置（通过 workspaceState）
- 提供 collection 验证功能

```typescript
export class QdrantCollectionManager implements IQdrantCollectionManager {
	constructor(
		private readonly client: QdrantClient,
		private readonly context: vscode.ExtensionContext,
		private readonly currentCollectionName: string,
	) {}

	async getAvailableCollections(): Promise<QdrantCollectionInfo[]> {
		// 调用 Qdrant /collections API
		// 标记当前项目的 collection
	}

	getEnabledCollections(): string[] {
		// 从 workspaceState 读取
		// 默认包含当前项目的 collection
	}

	async setEnabledCollections(collections: string[]): Promise<void> {
		// 保存到 workspaceState
	}
}
```

#### 3.2.2 扩展 QdrantVectorStore 支持多 Collection 查询

修改 `src/services/code-index/vector-store/qdrant-client.ts`：

```typescript
export class QdrantVectorStore implements IVectorStore {
	// 新增：支持多 collection 搜索
	async searchMultipleCollections(
		queryVector: number[],
		collectionNames: string[],
		directoryPrefix?: string,
		minScore?: number,
		maxResults?: number,
	): Promise<VectorStoreSearchResult[]> {
		// 并行查询多个 collections
		// 合并结果并按 score 排序
		// 返回 topK 结果
	}
}
```

#### 3.2.3 修改 CodeIndexSearchService

修改 `src/services/code-index/search-service.ts`：

```typescript
export class CodeIndexSearchService {
	async searchIndex(query: string, directoryPrefix?: string): Promise<VectorStoreSearchResult[]> {
		// 获取启用的 collections
		const enabledCollections = this.configManager.getEnabledCollections()

		// 如果只有一个 collection，使用原有方法
		// 如果有多个，使用新的 searchMultipleCollections
	}
}
```

#### 3.2.4 修改 CodeIndexConfigManager

修改 `src/services/code-index/config-manager.ts`：

```typescript
export class CodeIndexConfigManager {
	// 新增：获取启用的 collections
	getEnabledCollections(): string[] {
		// 从 workspaceState 读取
		// 默认返回当前项目的 collection
	}

	// 新增：设置启用的 collections
	async setEnabledCollections(collections: string[]): Promise<void> {
		// 保存到 workspaceState
	}
}
```

### 3.3 前端 UI 设计

#### 3.3.1 新建 CollectionSelector 组件

位置：`webview-ui/src/components/settings/CollectionSelector.tsx`

```typescript
interface CollectionSelectorProps {
	availableCollections: QdrantCollectionInfo[]
	enabledCollections: string[]
	onChange: (enabledCollections: string[]) => void
	disabled?: boolean
}

export const CollectionSelector: React.FC<CollectionSelectorProps> = ({
	availableCollections,
	enabledCollections,
	onChange,
	disabled,
}) => {
	// 渲染复选框列表
	// 当前项目的 collection 特殊标记
	// 全选/取消全选功能
}
```

#### 3.3.2 修改 SettingsView

在设置页面中添加 Collection 选择区域：

```typescript
// 在 SettingsView 中添加
const [availableCollections, setAvailableCollections] = useState<QdrantCollectionInfo[]>([])
const [enabledCollections, setEnabledCollections] = useState<string[]>([])

// 加载时请求数据
useEffect(() => {
  vscode.postMessage({ type: 'getAvailableCollections' })
}, [])

// 渲染 CollectionSelector
<CollectionSelector
  availableCollections={availableCollections}
  enabledCollections={enabledCollections}
  onChange={handleEnabledCollectionsChange}
/>
```

### 3.4 消息通信协议

#### 3.4.1 Webview → Extension

```typescript
// 获取可用 collections
type GetAvailableCollectionsMessage = {
	type: "getAvailableCollections"
}

// 更新启用的 collections
type UpdateEnabledCollectionsMessage = {
	type: "updateEnabledCollections"
	collections: string[]
}
```

#### 3.4.2 Extension → Webview

```typescript
// 返回可用 collections
type AvailableCollectionsResponse = {
	type: "availableCollections"
	collections: QdrantCollectionInfo[]
	enabledCollections: string[]
}
```

## 四、状态管理策略

根据 `docs/state-management-conventions.md` 的约定：

### 4.1 存储位置选择

- **enabledCollections**: 使用 `workspaceState`（工作区级别配置）
    - 原因：每个项目需要独立配置要检索的 collections
    - 通过 `ContextProxy.updateWorkspaceState()` 访问

### 4.2 配置键名

```typescript
// 在 packages/types/src/global-settings.ts 中添加
export const WORKSPACE_STATE_KEYS = {
	codeIndexEnabledCollections: "codeIndexEnabledCollections",
} as const
```

## 五、关键实现细节

### 5.1 多 Collection 搜索结果合并策略

```typescript
async searchMultipleCollections(
  queryVector: number[],
  collectionNames: string[],
  maxResults: number = 50
): Promise<VectorStoreSearchResult[]> {
  // 1. 并行查询所有 collections
  const searchPromises = collectionNames.map(name =>
    this.searchCollection(name, queryVector, maxResults)
      .catch(error => {
        console.warn(`Search failed for collection ${name}:`, error)
        return [] // 失败的 collection 返回空结果
      })
  )

  const results = await Promise.all(searchPromises)

  // 2. 合并所有结果
  const allResults = results.flat()

  // 3. 按 score 降序排序
  allResults.sort((a, b) => b.score - a.score)

  // 4. 返回前 maxResults 个
  return allResults.slice(0, maxResults)
}
```

### 5.2 默认行为

- 首次使用或没有配置时，默认只启用当前项目的 collection
- 当前项目的 collection 在 UI 中特殊标记（如显示"当前项目"标签）
- 用户可以随时添加/移除其他 collections

### 5.3 错误处理

- 某个 collection 查询失败时，记录日志但继续处理其他 collection
- 所有 collections 都失败时，向用户显示错误信息
- 定期检查配置的 collections 是否仍然可用

## 六、测试策略

### 6.1 单元测试

- `QdrantCollectionManager.getAvailableCollections()`
- `QdrantCollectionManager.getEnabledCollections()`
- `QdrantVectorStore.searchMultipleCollections()`
- 搜索结果合并逻辑

### 6.2 集成测试

- 完整的多 collection 搜索流程
- 配置保存和读取
- UI 交互流程

## 七、实施步骤

### Phase 1: 后端基础

1. 定义类型和接口
2. 创建 QdrantCollectionManager
3. 扩展 QdrantVectorStore
4. 修改 CodeIndexConfigManager
5. 修改 CodeIndexSearchService

### Phase 2: 前端实现

6. 创建 CollectionSelector 组件
7. 修改 SettingsView
8. 实现消息通信

### Phase 3: 测试和优化

9. 编写测试
10. 国际化翻译
11. 性能优化（如缓存 collections 列表）

## 八、风险和对策

| 风险                         | 对策                                         |
| ---------------------------- | -------------------------------------------- |
| Collections 数量过多影响性能 | 实现分页或虚拟滚动；缓存 collections 列表    |
| 多 collection 搜索性能下降   | 并行查询；设置合理的超时时间；结果缓存       |
| Collection 被删除导致错误    | 定期验证；友好的错误提示；自动从启用列表移除 |
| 向量维度不匹配               | 查询前验证；跳过不匹配的 collections         |

## 九、后续扩展

- 支持 collection 分组管理
- 支持 collection 权重配置（影响搜索结果排序）
- 支持跨 Qdrant 服务的 collection 选择
- Collection 使用统计和监控

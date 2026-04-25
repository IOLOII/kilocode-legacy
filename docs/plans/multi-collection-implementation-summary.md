# 多向量库 Collection 选择功能 - 实现总结

## ✅ 已完成的工作

### 1. 类型定义和接口

#### packages/types/src/codebase-index.ts

- 添加了 `QdrantCollectionInfo` 接口：表示 Qdrant collection 的信息
- 添加了 `CollectionSelectionConfig` 接口：表示 collection 选择配置

#### src/services/code-index/interfaces/collection-manager.ts

- 创建了 `IQdrantCollectionManager` 接口
- 定义了获取、设置、验证 collections 的方法

### 2. 后端服务实现

#### src/services/code-index/collection-manager.ts

创建了 `QdrantCollectionManager` 类，实现：

- `getAvailableCollections()` - 从 Qdrant 获取所有 collections
- `getEnabledCollections()` - 从 workspaceState 获取启用的 collections
- `setEnabledCollections()` - 保存启用的 collections 到 workspaceState
- `validateCollection()` - 验证 collection 是否存在
- `validateAndCleanupEnabledCollections()` - 清理无效的 collection 配置

#### src/services/code-index/vector-store/qdrant-client.ts

扩展了 `QdrantVectorStore` 类：

- 添加了 `searchMultipleCollections()` 方法支持多 collection 并行搜索
- 添加了 `getClient()` 和 `getCollectionName()` 公共方法
- 实现了结果合并和排序逻辑

#### src/services/code-index/config-manager.ts

扩展了 `CodeIndexConfigManager` 类：

- 添加了 `getEnabledCollections()` 方法
- 添加了 `setEnabledCollections()` 方法

#### src/services/code-index/search-service.ts

扩展了 `CodeIndexSearchService` 类：

- 添加了 `searchMultipleCollections()` 方法
- 支持传入 collection 名称数组进行多 collection 搜索

### 3. UI 组件实现

#### webview-ui/src/components/settings/CollectionSelector.tsx

创建了 Collection 选择组件：

- 复选框列表显示所有可用 collections
- 当前项目 collection 特殊标记
- 全选/取消全选功能
- 显示每个 collection 的 points 数量和向量维度

#### webview-ui/src/components/chat/kilocode/CollectionSelectorSection.tsx

创建了集成组件：

- 处理获取可用 collections
- 管理 enabled collections 状态
- 与后端通信

### 4. 前后端消息通信

#### src/core/webview/webviewMessageHandler.ts

添加了消息处理：

- `getAvailableCollections` - 获取可用 collections
- `updateEnabledCollections` - 更新启用的 collections

### 5. 接口导出

#### src/services/code-index/interfaces/index.ts

- 导出了 `collection-manager` 接口

## 📁 已创建/修改的文件列表

```
packages/types/src/codebase-index.ts (修改)
src/services/code-index/interfaces/collection-manager.ts (新建)
src/services/code-index/interfaces/index.ts (修改)
src/services/code-index/collection-manager.ts (新建)
src/services/code-index/vector-store/qdrant-client.ts (修改)
src/services/code-index/config-manager.ts (修改)
src/services/code-index/search-service.ts (修改)
webview-ui/src/components/settings/CollectionSelector.tsx (新建)
webview-ui/src/components/chat/kilocode/CollectionSelectorSection.tsx (新建)
src/core/webview/webviewMessageHandler.ts (修改)
```

## 🔄 还需要完成的工作

### 1. 在 CodeIndexPopover 中集成 CollectionSelector

需要在 `webview-ui/src/components/chat/CodeIndexPopover.tsx` 中：

- 导入 `CollectionSelectorSection` 组件
- 在合适的位置渲染组件（建议在高级设置部分）
- 添加状态管理

示例代码：

```tsx
// 在 imports 中添加
import { CollectionSelectorSection } from "./kilocode/CollectionSelectorSection"

// 在渲染部分添加（建议在高级设置折叠面板中）
{
	currentSettings.codebaseIndexEnabled && <CollectionSelectorSection />
}
```

### 2. 完善 getAvailableCollections 实现

当前 `webviewMessageHandler.ts` 中的 `getAvailableCollections` 处理是占位实现，需要：

- 实例化 `QdrantCollectionManager`
- 调用 `getAvailableCollections()` 方法
- 返回实际的 collections 列表

### 3. 国际化翻译

需要添加以下翻译键值到 i18n 文件：

```json
{
	"settings:codebaseIndex": {
		"availableCollections": "Available Collections",
		"currentProject": "Current Project",
		"selectAll": "Select All",
		"deselectAll": "Deselect All",
		"pointsCount": "{{count}} points",
		"vectorSize": "{{size}}d",
		"selectedCollectionsSummary": "{{selected}} of {{total}} collections selected",
		"noCollectionsAvailable": "No collections available",
		"collectionSelectionTitle": "Collection Selection",
		"collectionSelectionDescription": "Select which collections to include in code search",
		"loadingCollections": "Loading collections...",
		"fetchCollectionsError": "Failed to fetch collections",
		"retry": "Retry",
		"refresh": "Refresh",
		"refreshing": "Refreshing..."
	}
}
```

### 4. 单元测试和集成测试

需要编写测试：

- `QdrantCollectionManager` 的单元测试
- `searchMultipleCollections` 方法的测试
- 消息通信的集成测试
- UI 组件的测试

### 5. 完善 CodeIndexManager 集成

可能需要：

- 在 `CodeIndexManager` 中暴露获取 `QdrantCollectionManager` 的方法
- 确保 `getConfigManager()` 方法可用

## 🎯 核心功能实现

多 collection 搜索的核心逻辑已实现：

```typescript
// 并行搜索多个 collections
async searchMultipleCollections(
  queryVector: number[],
  collectionNames: string[],
  directoryPrefix?: string,
  minScore?: number,
  maxResults?: number
): Promise<VectorStoreSearchResult[]> {
  // 1. 并行查询所有 collections
  const searchPromises = collectionNames.map(async (collectionName) => {
    try {
      const results = await this.searchCollection(collectionName, queryVector, ...)
      return results.map(result => ({ ...result, _collectionName: collectionName }))
    } catch (error) {
      console.warn(`Search failed for collection ${collectionName}:`, error)
      return []
    }
  })

  // 2. 合并并按分数排序
  const allResults = await Promise.all(searchPromises)
  const mergedResults = allResults
    .flat()
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults)

  return mergedResults
}
```

## 💡 使用说明

### 后端使用

```typescript
// 获取启用的 collections
const enabledCollections = configManager.getEnabledCollections(context)

// 搜索多个 collections
const results = await searchService.searchMultipleCollections(context, query, enabledCollections, directoryPrefix)
```

### 前端使用

```tsx
// 使用 CollectionSelectorSection 组件
<CollectionSelectorSection />

// 或使用 CollectionSelector 组件
<CollectionSelector
  availableCollections={availableCollections}
  enabledCollections={enabledCollections}
  onChange={handleEnabledCollectionsChange}
/>
```

## 📝 注意事项

1. **状态存储**：collection 选择配置存储在 `workspaceState` 中，每个工作区独立
2. **默认行为**：首次使用时默认只启用当前项目的 collection
3. **错误处理**：某个 collection 查询失败时会记录日志但继续处理其他 collection
4. **向后兼容**：现有功能不受影响，新功能是可选的

## 🔧 后续优化建议

1. **缓存**：可以缓存 collections 列表，减少 Qdrant API 调用
2. **自动刷新**：定期自动刷新 collections 列表
3. **搜索性能**：对于大量 collections，可以实现分页或虚拟滚动
4. **Collection 分组**：支持按项目或标签分组管理 collections

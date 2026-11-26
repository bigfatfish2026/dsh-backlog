/** 插件配置：只有一个库路径，默认落在 ~/.dsh/backlog 下。 */
export interface Config {
  /** SQLite 文件路径；目录不存在会递归创建。 */
  dbPath?: string
}

export const DEFAULT_DB_PATH = '~/.dsh/backlog/backlog.db'

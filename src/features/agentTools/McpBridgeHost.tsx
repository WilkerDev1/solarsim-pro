import React, { useEffect } from 'react';
import { connectMcpBridge } from './mcpBridge';
import { localMcpBridge } from '../../platform/runtime';

/** Executes tool calls forwarded by the local MCP server (Electron main). Renders nothing; inert outside Electron. */
export const McpBridgeHost: React.FC = () => {
  useEffect(() => {
    const api = localMcpBridge();
    return api ? connectMcpBridge(api) : undefined;
  }, []);
  return null;
};

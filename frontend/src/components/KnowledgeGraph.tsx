import { useEffect, useMemo, useState } from "react";
import { Background, BaseEdge, MarkerType, ReactFlow, type EdgeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { api, type GraphData, relationLabel } from "../api";

export function graphColumns(graph: GraphData) {
  const ids = new Set(graph.nodes.map((n) => n.id));
  const incoming = new Set<string>();
  const outgoing = new Map<string, string[]>();
  for (const link of graph.edges) {
    if (!ids.has(link.parent_card_id) || !ids.has(link.child_card_id)) continue;
    const list = outgoing.get(link.parent_card_id) ?? [];
    list.push(link.child_card_id);
    outgoing.set(link.parent_card_id, list);
    incoming.add(link.child_card_id);
  }
  const roots = graph.nodes.filter((n) => !incoming.has(n.id));
  const columns: Map<number, string[]> = new Map();
  const visited = new Set<string>();
  for (const root of [...roots, ...graph.nodes]) {
    if (visited.has(root.id)) continue;
    const queue: [string, number][] = [[root.id, 0]];
    visited.add(root.id);
    for (let i = 0; i < queue.length; i++) {
      const [id, depth] = queue[i];
      const layer = columns.get(depth) ?? [];
      layer.push(id);
      columns.set(depth, layer);
      for (const child of outgoing.get(id) ?? []) {
        if (!visited.has(child)) {
          visited.add(child);
          queue.push([child, depth + 1]);
        }
      }
    }
  }
  return columns;
}

function RelationEdge({ id, sourceX, sourceY, targetX, targetY, markerEnd, label, data }: EdgeProps) {
  const distance = Math.hypot(targetX - sourceX, targetY - sourceY) || 1;
  const bend = typeof data?.bend === "number" ? data.bend : 0;
  const centerX = (sourceX + targetX) / 2;
  const centerY = (sourceY + targetY) / 2;
  const offsetX = (sourceY - targetY) * bend / distance;
  const offsetY = (targetX - sourceX) * bend / distance;
  const path = `M ${sourceX} ${sourceY} Q ${centerX + offsetX} ${centerY + offsetY} ${targetX} ${targetY}`;
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} label={label}
    labelX={centerX + offsetX / 2} labelY={centerY + offsetY / 2} />;
}

const EDGE_TYPES = { relation: RelationEdge };

export function KnowledgeGraph({ paperId, onCard }: { paperId: string; onCard: (id: string) => void }) {
  const [graph, setGraph] = useState<GraphData>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    let current = true;
    api.graph(paperId).then((result) => { if (current) setGraph(result); })
      .catch((e) => { if (current) setError(String(e)); });
    return () => { current = false; };
  }, [paperId]);
  const flow = useMemo(() => {
    if (!graph) return { nodes: [], edges: [] };
    const needle = query.trim().toLocaleLowerCase();
    const visible = graph.nodes.filter((n) => n.title.toLocaleLowerCase().includes(needle));
    const included = new Set(visible.map((n) => n.id));
    const edges = graph.edges.filter((e) => included.has(e.parent_card_id) && included.has(e.child_card_id));
    const titles = new Map(visible.map((n) => [n.id, n.title]));
    const nodes = [...graphColumns({ nodes: visible, edges })].flatMap(([depth, ids]) =>
      ids.map((id, index) => ({
        id, position: { x: depth * 220, y: index * 84 }, data: { label: titles.get(id) },
        ariaLabel: `開啟 ${titles.get(id)}`,
      })));
    const groups = new Map<string, number>();
    return { nodes, edges: edges.map((e) => {
      const key = `${e.parent_card_id}:${e.child_card_id}`;
      const index = groups.get(key) ?? 0;
      groups.set(key, index + 1);
      return {
        id: e.id, source: e.parent_card_id, target: e.child_card_id, type: "relation",
        data: { bend: 48 + index * 45 },
        label: relationLabel(e.kind), markerEnd: { type: MarkerType.ArrowClosed },
      };
    }) };
  }, [graph, query]);
  return <section className="panel">
    <h2>知識圖譜</h2>
    <label>搜尋節點<input type="search" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    {graph && flow.nodes.length === 0 && <p>沒有符合的卡片。</p>}
    {flow.nodes.length > 0 && <div className="knowledge-graph" data-testid="knowledge-graph">
      <ReactFlow key={query} nodes={flow.nodes} edges={flow.edges} edgeTypes={EDGE_TYPES} fitView nodesDraggable={false} nodesConnectable={false}
        onNodeClick={(_, node) => onCard(node.id)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          const id = (e.target as HTMLElement).closest<HTMLElement>(".react-flow__node")?.dataset.id;
          if (id) onCard(id);
        }}>
        <Background />
      </ReactFlow>
    </div>}
  </section>;
}

import {type Result, ok, err, validationError} from '@faicad/faijs/api';
import type { BendFeature, FlangeFeature, LocalBendFeature, RegionShape, SheetMetalPart, SheetMetalWarning } from './types.js';

/** Id of the root flat — the part's base flat, present as the root of every graph. */
export const ROOT_FLAT_ID = 'root';

/** A flat region in the feature graph (the part's base plus every flange face). */
export interface FlatNode {
  id: string;
  isRoot: boolean;
  flange?: FlangeFeature | undefined;
  /** Placement descriptor for a region on the moving side of an in-plane bend. */
  localBend?: { feature: LocalBendFeature; role: 'moving' } | undefined;
  /** Explicit local polygon boundary when the region is not a plain rectangle. */
  shape?: RegionShape | undefined;
}

/** A bend connecting two flats. `parent`/`child` are flat ids; `bend` is the recorded feature. */
export interface BendEdge {
  bend: BendFeature;
  parent: string;
  child: string;
}

/** Graph view of an authored part: flats = nodes, bends = edges. */
export interface FeatureGraph {
  nodes: Map<string, FlatNode>;
  edges: BendEdge[];
  /** Root node id after applying in-plane splits (defaults to {@link ROOT_FLAT_ID}). */
  rootId?: string | undefined;
}

/** A bend that survives in the spanning tree, paired with its source/target flat. */
export interface TreeBend {
  bend: BendFeature;
  parent: string;
  child: string;
}

/** A non-tree edge that must be cut to flatten a closed profile. */
export interface SeamCut {
  bend: BendFeature;
  between: [string, string];
}

/** Result of a spanning-tree build over a feature graph: BFS-ordered tree bends, seam cuts, and the flat nodes. */
export interface FeatureTree {
  rootId: string;
  /** Tree edges in breadth-first order (parents precede their children). */
  bends: TreeBend[];
  seams: SeamCut[];
  nodes: Map<string, FlatNode>;
  warnings: SheetMetalWarning[];
}

/**
 * Build the feature graph for an authored part. Each flange contributes a flat
 * node `flange.id`; bends connect a parent flat to a child flat. A bend whose id
 * matches a flange id (the flange's own fold) is wired parent→flange; any other
 * bend is matched to a flange by id suffix `<flange>::<n>` or defaults to a
 * root-anchored edge so authored parts always produce a connected graph.
 *
 * @param part - the authored sheet-metal part to graph.
 * @returns a `Result<FeatureGraph>` — `ok` with `{ nodes, edges }` on success,
 * or `err` with a `validationError` for a non-positive thickness, duplicate
 * flange/bend ids, or bends that resolve to no flange flat.
 * @example
 * const graph = buildFeatureGraph(part)
 */
export function buildFeatureGraph(part: SheetMetalPart): Result<FeatureGraph> {
  if (!Number.isFinite(part.thickness) || part.thickness <= 0) {
    return err(validationError('INVALID_THICKNESS', `part.thickness must be positive, got ${part.thickness}`));
  }

  const nodes = new Map<string, FlatNode>();
  nodes.set(ROOT_FLAT_ID, { id: ROOT_FLAT_ID, isRoot: true });

  const flangeById = new Map<string, FlangeFeature>();
  for (const flange of part.flanges) {
    if (nodes.has(flange.id)) {
      return err(validationError('DUPLICATE_FLAT', `duplicate flange/flat id '${flange.id}'`));
    }
    nodes.set(flange.id, { id: flange.id, isRoot: false, flange });
    flangeById.set(flange.id, flange);
  }

  // Apply in-plane bends in authoring order: each replaces its target region with
  // a fixed node (inheriting the target's placement) and a moving node whose
  // placement is the local bend edge. A fixed node keeps the target's flange /
  // earlier-local-bend descriptor so the spanning tree still places it correctly.
  let rootId = ROOT_FLAT_ID;
  const localBends = part.localBends ?? [];
  const seenLocalIds = new Set<string>();
  for (const lb of localBends) {
    if (lb.id === '' || lb.id.includes('::') || seenLocalIds.has(lb.id)) {
      return err(validationError('DUPLICATE_BEND', `invalid or duplicate local bend id '${lb.id}'`));
    }
    seenLocalIds.add(lb.id);
    const target = nodes.get(lb.region);
    if (target === undefined) {
      return err(
        validationError('UNRESOLVED_LOCAL_BEND', `local bend '${lb.id}' targets unknown region '${lb.region}'`)
      );
    }
    if (nodes.has(lb.fixedId) || nodes.has(lb.movingId)) {
      return err(validationError('DUPLICATE_FLAT', `local bend '${lb.id}' produces duplicate region ids`));
    }
    nodes.delete(lb.region);
    nodes.set(lb.fixedId, {
      id: lb.fixedId,
      isRoot: target.isRoot,
      ...(target.flange !== undefined ? { flange: target.flange } : {}),
      ...(target.localBend !== undefined ? { localBend: target.localBend } : {}),
      shape: lb.fixedShape,
    });
    nodes.set(lb.movingId, {
      id: lb.movingId,
      isRoot: false,
      localBend: { feature: lb, role: 'moving' },
      shape: lb.movingShape,
    });
    if (target.isRoot) rootId = lb.fixedId;
  }

  const edges: BendEdge[] = [];
  const seenBendIds = new Set<string>();
  for (const bend of part.bends) {
    if (seenBendIds.has(bend.id)) {
      return err(validationError('DUPLICATE_BEND', `duplicate bend id '${bend.id}'`));
    }
    seenBendIds.add(bend.id);

    // A contour-flange bend (`contour::<flange>::<n>`) is one arc of a multi-bend
    // contour flange. The contour flange records its own developed strip in
    // `part.contourFlanges` and lays out independently of the bend spanning tree
    // (its development is non-rectilinear, like a miter), so its bends never enter
    // the graph — they would resolve to no flange flat and break the tree.
    if (bend.id.startsWith('contour::')) continue;

    // Hem and jog sub-bends (`hem::<id>::<n>` / `jog::<id>::<n>`) are the curl/step
    // arcs of a recorded hem or jog. Like contour bends they record their own
    // developed strip (in `part.hems` / `part.jogs`) and lay out non-rectilinearly,
    // so they never enter the spanning tree.
    if (bend.id.startsWith('hem::') || bend.id.startsWith('jog::')) continue;

    // Local bend edges are emitted below from the surviving moving nodes, so a
    // bend that replaced a region still points at that region's fixed descendant.
    if (bend.id.startsWith('localBend::')) continue;

    // A seam bend (`seam::<parent>::<child>`) is an explicit edge between two
    // already-authored flats — the cycle-closing edge of a tube/box profile.
    if (bend.id.startsWith('seam::')) {
      const withoutPrefix = bend.id.slice('seam::'.length);
      const sep = withoutPrefix.lastIndexOf('::');
      const rawParent = sep >= 0 ? withoutPrefix.slice(0, sep) : undefined;
      const rawChild = sep >= 0 ? withoutPrefix.slice(sep + 2) : undefined;
      const parent = rawParent === undefined ? undefined : resolveFlatAlias(rawParent, nodes, rootId);
      const child = rawChild === undefined ? undefined : resolveFlatAlias(rawChild, nodes, rootId);
      if (parent === undefined || child === undefined) {
        return err(
          validationError('UNRESOLVED_SEAM', `seam bend '${bend.id}' references an unknown flat`)
        );
      }
      edges.push({ bend, parent, child });
      continue;
    }

    let child = nodes.has(bend.id) ? bend.id : undefined;
    if (child === undefined) {
      for (const node of nodes.values()) {
        if (node.flange !== undefined && node.flange.id === bend.id) {
          child = node.id;
          break;
        }
      }
    }
    if (child === undefined) {
      const base = bend.id.split('::')[0];
      if (base !== undefined) {
        for (const node of nodes.values()) {
          if (node.flange !== undefined && node.flange.id === base) {
            child = node.id;
            break;
          }
        }
      }
    }
    if (child === undefined) {
      return err(
        validationError('UNRESOLVED_BEND', `bend '${bend.id}' does not correspond to any flange flat`)
      );
    }
    const childNode = nodes.get(child);
    const flange = childNode?.flange ?? flangeById.get(bend.id);
    const parent = resolveParentFlat(flange, nodes, rootId);
    if (parent === undefined) {
      return err(validationError('UNRESOLVED_BEND', `bend '${bend.id}' has no parent flat`));
    }
    edges.push({ bend, parent, child });
  }

  for (const node of nodes.values()) {
    if (node.localBend === undefined) continue;
    const feature = node.localBend.feature;
    if (!nodes.has(feature.fixedId)) {
      return err(
        validationError('UNRESOLVED_LOCAL_BEND', `local bend '${feature.id}' has no fixed parent flat`)
      );
    }
    edges.push({ bend: feature.bend, parent: feature.fixedId, child: node.id });
  }

  return ok({ nodes, edges, rootId });
}

function resolveFlatAlias(raw: string, nodes: Map<string, FlatNode>, rootId: string): string | undefined {
  if (nodes.has(raw)) return raw;
  if (raw === 'base' || raw === 'face-0') return nodes.has(rootId) ? rootId : ROOT_FLAT_ID;
  for (const node of nodes.values()) {
    if (node.flange !== undefined && node.flange.id === raw) return node.id;
  }
  return undefined;
}

function resolveParentFlat(
  flange: FlangeFeature | undefined,
  nodes: Map<string, FlatNode>,
  rootId: string = ROOT_FLAT_ID
): string | undefined {
  if (flange === undefined) return nodes.has(rootId) ? rootId : ROOT_FLAT_ID;
  const ref = flange.baseEdge;
  // Chained flanges name their parent flat directly; `face-0` is the base flat.
  if (ref.parentId !== undefined && ref.parentId !== 'face-0' && nodes.has(ref.parentId)) {
    return ref.parentId;
  }
  if ((ref.parentId === undefined || ref.parentId === ROOT_FLAT_ID || ref.parentId === 'face-0') && nodes.has(rootId)) {
    return rootId;
  }
  if (nodes.has(`face-${ref.faceIndex}`)) return `face-${ref.faceIndex}`;
  return nodes.has(ROOT_FLAT_ID) ? ROOT_FLAT_ID : undefined;
}

/**
 * Spanning tree over the feature graph, rooted at the base flat. Tree edges are
 * returned BFS-ordered (every parent appears before its children); edges that
 * would close a cycle (box/closed profiles) become seam cuts with a warning.
 *
 * @param graph - the feature graph built by {@link buildFeatureGraph}.
 * @param rootId - the flat id to root the tree at; defaults to {@link ROOT_FLAT_ID}.
 * @returns a `Result<FeatureTree>` — `ok` with the BFS-ordered tree bends, seam
 * cuts, flat nodes, and warnings, or `err` with a `validationError` when the
 * root is unknown or some flat is unreachable from the root.
 * @example
 * const tree = buildFeatureTree(graph)
 */
export function buildFeatureTree(graph: FeatureGraph, rootId: string = ROOT_FLAT_ID): Result<FeatureTree> {
  const requestedRoot = rootId;
  if (!graph.nodes.has(requestedRoot) && graph.rootId !== undefined && graph.nodes.has(graph.rootId)) {
    rootId = graph.rootId;
  }
  if (!graph.nodes.has(rootId)) {
    return err(validationError('UNKNOWN_ROOT', `root flat '${rootId}' not present in graph`));
  }

  // Authored seam bends (`seam::…`) are explicitly the cycle-closing edges of a
  // closed profile. They must never enter the spanning tree, or the BFS can grab a
  // seam as a tree edge and demote a real authored bend to the seam cut — placing
  // its child flat off the wrong frame. Exclude them from BFS and record them as
  // seam cuts directly, so authored seams are always the non-tree edges.
  const seamEdges: BendEdge[] = [];
  const treeCandidates: BendEdge[] = [];
  for (const edge of graph.edges) {
    if (edge.bend.id.startsWith('seam::')) seamEdges.push(edge);
    else treeCandidates.push(edge);
  }

  const adjacency = new Map<string, BendEdge[]>();
  for (const id of graph.nodes.keys()) adjacency.set(id, []);
  for (const edge of treeCandidates) {
    adjacency.get(edge.parent)?.push(edge);
    adjacency.get(edge.child)?.push(edge);
  }

  const visited = new Set<string>([rootId]);
  const treeEdges = new Set<BendEdge>();
  const bends: TreeBend[] = [];
  const queue: string[] = [rootId];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    for (const edge of adjacency.get(current) ?? []) {
      if (treeEdges.has(edge)) continue;
      const next = edge.parent === current ? edge.child : edge.parent;
      if (visited.has(next)) continue;
      visited.add(next);
      treeEdges.add(edge);
      bends.push({ bend: edge.bend, parent: current, child: next });
      queue.push(next);
    }
  }

  const warnings: SheetMetalWarning[] = [];
  const seams: SeamCut[] = [];
  const recordSeam = (edge: BendEdge): void => {
    seams.push({ bend: edge.bend, between: [edge.parent, edge.child] });
    warnings.push({
      code: 'SEAM_CUT',
      message: `closed profile: bend '${edge.bend.id}' (${edge.parent}↔${edge.child}) becomes a seam cut`,
      featureId: edge.bend.id,
    });
  };
  for (const edge of seamEdges) recordSeam(edge);
  // A non-seam edge left out of the tree closes a cycle authored without a seam.
  for (const edge of treeCandidates) {
    if (treeEdges.has(edge)) continue;
    recordSeam(edge);
  }

  for (const node of graph.nodes.values()) {
    if (!visited.has(node.id)) {
      return err(
        validationError('DISCONNECTED_FLAT', `flat '${node.id}' is not reachable from root '${rootId}'`)
      );
    }
  }

  return ok({ rootId, bends, seams, nodes: graph.nodes, warnings });
}

/**
 * Convenience: graph + spanning tree in one call.
 *
 * @param part - the authored sheet-metal part to graph and tree.
 * @param rootId - the flat id to root the tree at; defaults to {@link ROOT_FLAT_ID}.
 * @returns a `Result<FeatureTree>` — `ok` with the feature tree, or the first
 * `err` produced by {@link buildFeatureGraph} or {@link buildFeatureTree}.
 * @example
 * const tree = featureTree(part)
 */
export function featureTree(part: SheetMetalPart, rootId: string = ROOT_FLAT_ID): Result<FeatureTree> {
  const graph = buildFeatureGraph(part);
  if (!graph.ok) return graph;
  return buildFeatureTree(graph.value, rootId);
}

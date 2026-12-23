import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ApiState } from "@/components/ApiState";
import { destructiveActionLabel } from "@/components/ConfirmDestructiveDialog";
import { PromptDialog } from "@/components/PromptDialog";
import { Button } from "@/components/ui/button";
import { ResourceTable } from "@/components/ResourceTable";
import { ReadError, useInventoryParams, usePage } from "@/components/Inventory";
import { Input } from "@/components/ui/input";
import { useConfirmDestructive } from "@/hooks/use-confirm-destructive";
import { useTableSelection } from "@/hooks/use-table-selection";
import { useCreateNetwork, useNetworks, useRemoveNetwork, networksQueryKey } from "@/hooks/use-networks";
import { removeNetwork } from "@/lib/api/resources";
import { runBulkAction } from "@/lib/bulk-action";
import { NetworkSummary } from "@/lib/api/types";
import { inferComposeProjectFromName, keepGroupsTogether, sortByName } from "@/lib/resource-groups";

const DEFAULT_NETWORKS = ["bridge", "host", "none"];

const projectOf = (network: NetworkSummary) =>
  DEFAULT_NETWORKS.includes(network.name) ? null : inferComposeProjectFromName(network.name);

export default function Networks() {
  const { filter, setFilter, params, update } = useInventoryParams();
  const [progress, setProgress] = useState("");
  const [failed, setFailed] = useState<string[]>([]);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);

  const networksQuery = useNetworks();
  const queryClient = useQueryClient();
  const createMutation = useCreateNetwork();
  const removeMutation = useRemoveNetwork();
  const { confirm, confirmationDialog } = useConfirmDestructive();
  const defaultNetworks = DEFAULT_NETWORKS;

  const networks = networksQuery.data ?? [];

  const identify = (item: NetworkSummary) => item.id;
  const reason = (item: NetworkSummary) => (DEFAULT_NETWORKS.includes(item.name) ? "Built-in network" : "");
  const label = (item: NetworkSummary) => item.name;
  const filtered = networks.filter((item) =>
    Object.values(item).join(" ").toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const sorted =
    params.get("sort") === "name" ? sortByName(filtered, label, projectOf) : keepGroupsTogether(filtered, projectOf);
  const { rows, pager } = usePage(sorted, projectOf);
  const eligible = rows.filter((item) => !reason(item));
  const selection = useTableSelection(eligible.map(identify));
  const selectedNetworks = eligible.filter((item) => selection.selectedIdSet.has(identify(item)));
  const locked = !!(networksQuery.error || progress || removeMutation.isPending);

  if (networksQuery.isLoading) {
    return (
      <div className="p-6">
        <ApiState title="Loading networks" description="DockLite is fetching Docker networks." />
      </div>
    );
  }

  const confirmNetworkRemoval = (
    targets: NetworkSummary[],
    { title, description }: { title: string; description: string },
  ) =>
    confirm({
      title,
      description,
      items: targets.map((network) => network.name),
      // The subnet, gateway and driver options only exist on the engine, so a
      // removed network cannot be put back the way it was from DockLite.
      consequence:
        targets.length === 1
          ? "Containers attached to it lose the network, and its subnet and driver options are not stored anywhere — recreating it means configuring it again."
          : "Containers attached to them lose the network, and their subnets and driver options are not stored anywhere — recreating them means configuring them again.",
      confirmLabel: destructiveActionLabel("Delete", targets.length, "network"),
    });

  const handleRemove = async (network: NetworkSummary) => {
    const confirmed = await confirmNetworkRemoval([network], {
      title: "Delete network?",
      description: "DockLite will delete this network from the engine.",
    });

    if (!confirmed) return;

    try {
      await removeMutation.mutateAsync(network.id);
      toast.success(`Removed ${network.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to remove network");
    }
  };

  // Docker's built-in networks cannot be removed, so they never enter a batch —
  // and the confirmation must count what will actually go, not what was ticked.
  const removable = (items: NetworkSummary[]) => items.filter((network) => !defaultNetworks.includes(network.name));

  const removeNetworks = (items: NetworkSummary[], project?: string) =>
    runBulkAction(removable(items), (network) => removeNetwork(network.id), {
      onProgress: (n) => setProgress("Removing " + n + " of " + items.length),
      verb: "Removed",
      noun: "network",
      ...(project ? { context: project } : {}),
    }).finally(() => queryClient.invalidateQueries({ queryKey: networksQueryKey })); // one refetch per batch, not per item

  const handleBulkAction = async () => {
    const targets = removable(selectedNetworks);

    if (targets.length === 0) return;

    const confirmed = await confirmNetworkRemoval(targets, {
      title: `${destructiveActionLabel("Delete", targets.length, "network")}?`,
      description: `DockLite will delete ${targets.length === 1 ? "this network" : "these networks"} from the engine. Docker's built-in networks are left alone.`,
    });

    if (!confirmed) return;

    const result = await removeNetworks(targets);
    setProgress("");
    setFailed(result.failed.map(label));
    selection.replace(result.failed.map(identify));
  };
  return (
    <div className="page inventory">
      <header className="page-header">
        <div>
          <h1>Networks</h1>
          <p>
            {filtered.length} networks
            {rows.length !== eligible.length ? " · " + eligible.length + " removable on this page" : ""}
          </p>
        </div>
        <Button disabled={locked} onClick={() => setCreateDialogOpen(true)}>
          <Plus size={16} />
          Create Network
        </Button>
      </header>
      <div className="tools-row">
        <div className="relative flex-1 min-w-36">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} />
          <Input
            type="search"
            aria-label="Filter networks"
            placeholder="Filter networks..."
            className="pl-9"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <select
          className="sort"
          aria-label="Sort networks"
          value={params.get("sort") ?? ""}
          onChange={(e) => update({ sort: e.target.value })}
        >
          <option value="">Engine order</option>
          <option value="name">Name A–Z</option>
        </select>
        {selection.selectedCount > 0 && (
          <Button
            disabled={locked}
            title="Delete selected"
            variant="destructive"
            onClick={() => void handleBulkAction()}
          >
            <Trash2 size={16} />
            Delete {selection.selectedCount} selected
          </Button>
        )}
      </div>
      {progress && <p role="status">{progress}</p>}
      {!progress && failed.length > 0 && selection.selectedCount > 0 && (
        <p role="alert">Failed · {failed.join(", ")}. Selected for retry.</p>
      )}
      {networksQuery.error && (
        <ReadError resource="networks" retry={networksQuery.refetch} updated={networksQuery.dataUpdatedAt} />
      )}
      {rows.length ? (
        <ResourceTable
          items={rows}
          all={sorted}
          getId={identify}
          name={label}
          getProject={projectOf}
          protectedReason={reason}
          pending={locked}
          selection={selection}
          remove={handleRemove}
          columns={["Network", "Driver", "Scope", "Subnet", "Gateway"]}
          cells={(item) => (
            <>
              <td>
                <details>
                  <summary>{item.name}</summary>
                  <p>
                    {item.driver} · {item.scope}
                  </p>
                  <p>
                    {item.subnet} · {item.gateway}
                  </p>
                </details>
                {reason(item) && <small>default</small>} <small>{item.containers == null ? "Usage unknown" : item.containers + " attached"}</small>
              </td>
              <td>{item.driver}</td>
              <td>{item.scope}</td>
              <td>{item.subnet || "—"}</td>
              <td>{item.gateway || "—"}</td>
            </>
          )}
        />
      ) : (
        !networksQuery.error && (
          <div className="empty">
            {filter ? (
              <>
                No matches. <button onClick={() => setFilter("")}>Clear filters</button>
              </>
            ) : (
              "No networks yet."
            )}
          </div>
        )
      )}
      {pager}
      {confirmationDialog}
      <PromptDialog
        open={createDialogOpen}
        title="Create Network"
        label="Network name"
        placeholder="e.g. app-network"
        confirmLabel="Create Network"
        pending={createMutation.isPending}
        onOpenChange={setCreateDialogOpen}
        onSubmit={async (value) => {
          const network = await createMutation.mutateAsync({ name: value });
          toast.success(`Created ${network.name}`);
        }}
      />
    </div>
  );
}

import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { useEnvironmentProviders } from "../../state/environments";
import { Button } from "../ui/button";

export function CollaborationModelChoices({
  environmentId,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly onSelect: (model: ModelSelection) => void;
}) {
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const available = providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      provider.availability !== "unavailable" &&
      provider.models.some((model) => !model.isLegacy),
  );
  return (
    <div className="max-h-72 space-y-3 overflow-auto">
      {available.length === 0 ? (
        <p className="text-sm text-muted-foreground">No available models.</p>
      ) : null}
      {available.map((provider) => (
        <section key={provider.instanceId}>
          <h3 className="mb-1 text-sm font-medium">{provider.displayName ?? provider.driver}</h3>
          <div className="flex flex-wrap gap-1">
            {provider.models
              .filter((model) => !model.isLegacy)
              .map((model) => (
                <Button
                  key={model.slug}
                  size="xs"
                  variant="outline"
                  onClick={() => onSelect({ instanceId: provider.instanceId, model: model.slug })}
                >
                  {model.name}
                </Button>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}

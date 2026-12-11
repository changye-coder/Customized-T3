import { useGT } from "gt-react-native";
import { AppText } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { RowPressable } from "../../../components/ui/RowPressable";

export function SubagentWorktreeDisclosure(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const label = gt`Subagent worktrees (${{ count: props.count }})`;
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onPress}
      className="min-h-11 flex-row items-center gap-2 px-4 active:bg-subtle"
    >
      <SymbolView
        name={props.expanded ? "chevron.down" : "chevron.right"}
        size={12}
        tintColorClassName="accent-icon-muted"
      />
      <AppText className="shrink text-sm font-t3-medium text-foreground-muted">{label}</AppText>
    </RowPressable>
  );
}

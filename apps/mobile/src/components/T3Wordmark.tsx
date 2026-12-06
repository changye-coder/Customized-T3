import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 88 / 60;
  return (
    <Svg
      accessibilityLabel="J3"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="20 34 88 60"
    >
      <ThemedPath
        d="M30 34H56V45H26V38L30 34Z M44 48H56V82L44 94H29L20 85V73H31.5V80.5L34.5 83.5H41L44 80.5V48Z M67 34H98L108 44V56H96V47.5L93.5 45H67V34Z M76 59H99L108 68V84L98 94H67V83H93.5L96 80.5V72.5L93.5 70H76V59Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}

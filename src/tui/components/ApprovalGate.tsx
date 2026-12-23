import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { PlanArtifact, SlotConfig } from '../../types.js';

interface ApprovalGateProps {
  plan: PlanArtifact;
  implementer: SlotConfig;
  active: boolean;
  onApprove: () => void;
  onRevise: (feedback: string) => void;
  onEditExternal: () => void;
  onChangeImplementer: () => void;
  onCancel: () => void;
}

export function ApprovalGate({
  plan,
  implementer,
  active,
  onApprove,
  onRevise,
  onEditExternal,
  onChangeImplementer,
  onCancel,
}: ApprovalGateProps): React.ReactElement {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');

  useInput(
    (input, key) => {
      if (!active) return;

      if (revising) {
        if (key.escape) {
          setRevising(false);
          setFeedback('');
          return;
        }
        if (key.return) {
          const trimmed = feedback.trim();
          if (trimmed) {
            setRevising(false);
            setFeedback('');
            onRevise(trimmed);
          }
          return;
        }
        if (key.backspace || key.delete) {
          setFeedback((prev) => prev.slice(0, -1));
          return;
        }
        if (input && !key.ctrl && !key.meta) {
          setFeedback((prev) => prev + input);
        }
        return;
      }

      const lower = input.toLowerCase();
      if (lower === 'a' || key.return) {
        onApprove();
      } else if (lower === 'r') {
        setRevising(true);
      } else if (lower === 'e') {
        onEditExternal();
      } else if (lower === 'm') {
        onChangeImplementer();
      } else if (lower === 'x' || key.escape) {
        onCancel();
      }
    },
    { isActive: active },
  );

  const lineCount = plan.content.split(/\r?\n/).length;

  return (
    <Box
      flexDirection="column"
      borderStyle="double"
      borderColor="yellow"
      paddingX={1}
      marginBottom={1}
    >
      <Text bold color="yellow">
        Handoff Approval Gate — Plan Saved ({lineCount} lines)
      </Text>
      <Text dimColor>Artifact: {plan.filePath}</Text>
      <Text>
        Next Implementer:{' '}
        <Text bold color="green">
          {implementer.provider}:{implementer.model} ({implementer.effort})
        </Text>
      </Text>

      {revising ? (
        <Box marginTop={1} flexDirection="column">
          <Text color="cyan">
            Enter revision instructions for Planner (Enter to send, Esc cancel):
          </Text>
          <Box>
            <Text color="cyan">revise&gt; </Text>
            <Text>{feedback}</Text>
            <Text color="cyan">█</Text>
          </Box>
        </Box>
      ) : (
        <Box marginTop={1} gap={2} flexWrap="wrap">
          <Text color="green" bold>
            [a] Approve & Implement
          </Text>
          <Text color="cyan">[r] Revise Plan</Text>
          <Text color="white">[e] Open in $EDITOR</Text>
          <Text color="magenta">[m] Switch Implementer</Text>
          <Text color="red">[x] Cancel</Text>
        </Box>
      )}
    </Box>
  );
}

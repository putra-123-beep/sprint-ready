import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Heading,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';

// Issue panel Sprint Ready: readiness satu issue + saran estimasi dari
// riwayat + blocker/duplikat. Perubahan hanya lewat tombol Approve.

const BAND_APPEARANCE = {
  ready: 'success',
  'almost-ready': 'inprogress',
  'needs-work': 'moved',
  'not-ready': 'removed',
};

const BAND_LABEL = {
  ready: 'Ready',
  'almost-ready': 'Almost ready',
  'needs-work': 'Needs work',
  'not-ready': 'Not ready',
};

const App = () => {
  const [issueKey, setIssueKey] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    view.getContext().then(async (context) => {
      const key = context && context.extension && context.extension.issue
        ? context.extension.issue.key
        : null;
      if (!key) {
        setError('Could not detect this issue.');
        setLoading(false);
        return;
      }
      setIssueKey(key);
      try {
        const result = await invoke('getIssueData', { issueKey: key });
        setData(result);
      } catch (e) {
        setError(`Could not load readiness: ${e.message || e}`);
      } finally {
        setLoading(false);
      }
    }).catch(() => {
      setError('Could not load this panel.');
      setLoading(false);
    });
  }, []);

  const approveEstimate = async () => {
    if (!data || !data.estimate || data.estimate.suggestedPoints === null) return;
    setApproving(true);
    setNotice(null);
    try {
      const result = await invoke('applyEstimate', {
        issueKey,
        points: data.estimate.suggestedPoints,
      });
      setNotice(`Estimate ${result.points} pts applied to ${result.issueKey}.`);
      const refreshed = await invoke('getIssueData', { issueKey });
      setData(refreshed);
    } catch (e) {
      setError(`Could not apply estimate: ${e.message || e}`);
    } finally {
      setApproving(false);
    }
  };

  if (loading) {
    return (
      <Stack space="space.200" alignment="center">
        <Spinner size="medium" label="Loading readiness" />
      </Stack>
    );
  }

  if (error && !data) {
    return (
      <SectionMessage appearance="error" title="Something went wrong">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }

  const est = data.estimate;
  return (
    <Stack space="space.200">
      <Heading size="small">Sprint Ready — {issueKey}</Heading>
      <Box>
        <Lozenge appearance={BAND_APPEARANCE[data.readiness.band] || 'default'}>
          {BAND_LABEL[data.readiness.band] || data.readiness.band}
        </Lozenge>
        <Text> Readiness {data.readiness.score}/100</Text>
      </Box>
      {data.readiness.checks.map((c) => (
        <Text key={c.id}>
          {c.passed ? '✓' : '✗'} {c.label} ({c.weight} pts){c.passed ? '' : ` — ${c.reason}`}
        </Text>
      ))}
      {data.stale && (data.stale.band === 'stale' || data.stale.band === 'critical') && (
        <SectionMessage appearance="warning" title="Stale item">
          <Text>Last updated {data.stale.ageDays} days ago.</Text>
        </SectionMessage>
      )}
      {data.dependencies && data.dependencies.isBlocked && (
        <SectionMessage appearance="warning" title="Blocked">
          <Text>
            Blocked by {data.dependencies.unresolvedBlockers.map((b) => b.key).join(', ')}.
          </Text>
        </SectionMessage>
      )}
      {data.duplicateOf && data.duplicateOf.length > 0 && (
        <SectionMessage appearance="warning" title="Possible duplicate">
          <Text>
            Similar to {data.duplicateOf.map((d) => `${d.key} (${d.similarity})`).join(', ')}.
          </Text>
        </SectionMessage>
      )}
      {data.storyPoints ? (
        <Text>Estimate: {data.storyPoints} pts (already set)</Text>
      ) : est && est.suggestedPoints !== null ? (
        <Stack space="space.100">
          <Text>
            Suggested estimate: {est.suggestedPoints} pts · ~{est.suggestedCycleDays} days ·{' '}
            {est.confidence} confidence
          </Text>
          <Text>{est.reason}</Text>
          {est.evidence.map((e) => (
            <Text key={e.key}>
              {e.key} — {e.summary} · {e.storyPoints} pts · {e.cycleDays} days · similarity {e.similarity}
            </Text>
          ))}
          <Button appearance="primary" isDisabled={approving} onClick={approveEstimate}>
            {approving ? 'Applying…' : `Approve ${est.suggestedPoints} pts`}
          </Button>
        </Stack>
      ) : (
        <Text>No similar completed work found — estimate this issue manually.</Text>
      )}
      {notice && <SectionMessage appearance="confirmation" title="Done"><Text>{notice}</Text></SectionMessage>}
      {error && <SectionMessage appearance="error" title="Something went wrong"><Text>{error}</Text></SectionMessage>}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

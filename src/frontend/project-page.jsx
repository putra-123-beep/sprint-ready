import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';

// Halaman proyek Sprint Ready: readiness seluruh backlog + usulan sprint.
// Semua perubahan ke Jira hanya jalan lewat tombol Approve (human gate).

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

function ReadinessLozenge({ band, score }) {
  return (
    <Inline space="space.100" alignBlock="center">
      <Lozenge appearance={BAND_APPEARANCE[band] || 'default'}>{BAND_LABEL[band] || band}</Lozenge>
      <Text>{score}/100</Text>
    </Inline>
  );
}

function EstimateCell({ item, onApprove, approvingKey }) {
  if (item.storyPoints) {
    return <Text>{item.storyPoints} pts (set)</Text>;
  }
  const est = item.estimate;
  if (!est || est.suggestedPoints === null) {
    return <Text>No similar completed work — estimate manually.</Text>;
  }
  const evidence = est.evidence.map((e) => `${e.key} (${e.storyPoints} pts)`).join(', ');
  return (
    <Stack space="space.100">
      <Text>
        Suggest {est.suggestedPoints} pts · ~{est.suggestedCycleDays} days · {est.confidence} confidence
      </Text>
      <Text>Evidence: {evidence}</Text>
      <Button
        appearance="primary"
        isDisabled={approvingKey === item.key}
        onClick={() => onApprove(item.key, est.suggestedPoints)}
      >
        {approvingKey === item.key ? 'Applying…' : `Approve ${est.suggestedPoints} pts`}
      </Button>
    </Stack>
  );
}

const App = () => {
  const [projectKey, setProjectKey] = useState('');
  const [typedKey, setTypedKey] = useState('');
  const [data, setData] = useState(null);
  const [plan, setPlan] = useState(null);
  const [capacity, setCapacity] = useState('');
  const [loading, setLoading] = useState(true);
  const [planLoading, setPlanLoading] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [approvingKey, setApprovingKey] = useState(null);
  const [addingSprint, setAddingSprint] = useState(false);

  const loadData = async (key) => {
    setLoading(true);
    setError(null);
    try {
      const result = await invoke('getProjectData', { projectKey: key });
      setData(result);
    } catch (e) {
      setError(`Could not load backlog readiness: ${e.message || e}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    view.getContext().then((context) => {
      const key = context && context.extension && context.extension.project
        ? context.extension.project.key
        : null;
      if (key) {
        setProjectKey(key);
        loadData(key);
      } else {
        setLoading(false);
      }
    }).catch(() => setLoading(false));
  }, []);

  const approveEstimate = async (issueKey, points) => {
    setApprovingKey(issueKey);
    setNotice(null);
    try {
      const result = await invoke('applyEstimate', { issueKey, points });
      setNotice(`Estimate ${result.points} pts applied to ${result.issueKey}.`);
      await loadData(projectKey);
    } catch (e) {
      setError(`Could not apply estimate to ${issueKey}: ${e.message || e}`);
    } finally {
      setApprovingKey(null);
    }
  };

  const loadPlan = async () => {
    setPlanLoading(true);
    setError(null);
    try {
      const cap = capacity.trim() === '' ? undefined : Number(capacity);
      const result = await invoke('getSprintPlan', { projectKey, capacity: cap });
      setPlan(result);
    } catch (e) {
      setError(`Could not propose a sprint plan: ${e.message || e}`);
    } finally {
      setPlanLoading(false);
    }
  };

  const addPlannedToSprint = async () => {
    if (!plan || !plan.planned.length) return;
    setAddingSprint(true);
    setNotice(null);
    try {
      const result = await invoke('addToSprint', {
        projectKey,
        issueKeys: plan.planned.map((p) => p.key),
      });
      setNotice(`${result.moved.length} issue(s) added to sprint "${result.sprintName}".`);
      await loadData(projectKey);
    } catch (e) {
      setError(`Could not add issues to sprint: ${e.message || e}`);
    } finally {
      setAddingSprint(false);
    }
  };

  if (loading) {
    return (
      <Stack space="space.200" alignment="center">
        <Spinner size="large" label="Loading backlog readiness" />
      </Stack>
    );
  }

  if (!projectKey) {
    return (
      <Stack space="space.200">
        <Heading size="medium">Sprint Ready</Heading>
        <Text>We could not detect this project automatically. Type the project key to begin.</Text>
        <Inline space="space.100" alignBlock="center">
          <Textfield value={typedKey} onChange={(e) => setTypedKey(e.target.value)} placeholder="e.g. SR" />
          <Button
            appearance="primary"
            isDisabled={!typedKey.trim()}
            onClick={() => { const k = typedKey.trim().toUpperCase(); setProjectKey(k); loadData(k); }}
          >
            Load backlog
          </Button>
        </Inline>
        {error && <SectionMessage appearance="error" title="Something went wrong"><Text>{error}</Text></SectionMessage>}
      </Stack>
    );
  }

  const rows = (data ? data.items : []).map((item) => {
    const flags = [];
    if (item.stale && (item.stale.band === 'stale' || item.stale.band === 'critical')) {
      flags.push(`Stale (${item.stale.ageDays}d)`);
    }
    if (item.dependencies && item.dependencies.isBlocked) {
      flags.push(`Blocked by ${item.dependencies.unresolvedBlockers.map((b) => b.key).join(', ')}`);
    }
    if (item.duplicateOf && item.duplicateOf.length) {
      flags.push(`Duplicate of ${item.duplicateOf.map((d) => d.key).join(', ')}`);
    }
    const failedChecks = item.readiness.checks.filter((c) => !c.passed).map((c) => c.reason);
    return {
      key: item.key,
      cells: [
        { content: <Text>{item.key} — {item.summary}</Text> },
        { content: <ReadinessLozenge band={item.readiness.band} score={item.readiness.score} /> },
        { content: <Text>{failedChecks.length ? failedChecks.join('; ') : 'All checks passed'}</Text> },
        { content: <EstimateCell item={item} onApprove={approveEstimate} approvingKey={approvingKey} /> },
        { content: <Text>{flags.length ? flags.join('; ') : '—'}</Text> },
      ],
    };
  });

  return (
    <Stack space="space.200">
      <Heading size="large">Sprint Ready — {projectKey}</Heading>
      <Text>
        From messy backlog to a sprint plan in one click. Every estimate below comes from
        similar completed work, with the evidence shown — and nothing is applied to Jira
        until you press Approve.
      </Text>
      {notice && <SectionMessage appearance="confirmation" title="Done"><Text>{notice}</Text></SectionMessage>}
      {error && <SectionMessage appearance="error" title="Something went wrong"><Text>{error}</Text></SectionMessage>}
      {data && (
        <Inline space="space.200">
          <Text>{data.total} backlog items</Text>
          <Text>{data.counts.ready} ready</Text>
          <Text>{data.counts['almost-ready']} almost ready</Text>
          <Text>{data.counts['needs-work']} need work</Text>
          <Text>{data.counts['not-ready']} not ready</Text>
          <Text>{data.duplicates.length} duplicate pair(s)</Text>
          <Text>{data.stale.length} stale item(s)</Text>
        </Inline>
      )}
      <Tabs>
        <TabList>
          <Tab>Backlog readiness</Tab>
          <Tab>Sprint plan</Tab>
        </TabList>
        <TabPanel>
          <Box padding="space.200">
            <DynamicTable
              head={{ cells: [
                { content: 'Issue' },
                { content: 'Readiness' },
                { content: 'Missing' },
                { content: 'Estimate from history' },
                { content: 'Flags' },
              ] }}
              rows={rows}
              emptyView={<Text>No backlog items found in this project.</Text>}
            />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box padding="space.200">
            <Stack space="space.200">
              <Text>
                Proposes a sprint from the most-ready backlog items first, up to the team
                capacity. Blocked, duplicate, and unestimated items are deferred with a reason.
              </Text>
              <Inline space="space.100" alignBlock="center">
                <Textfield
                  value={capacity}
                  onChange={(e) => setCapacity(e.target.value)}
                  placeholder="Capacity in points (blank = last velocity)"
                />
                <Button appearance="primary" isDisabled={planLoading} onClick={loadPlan}>
                  {planLoading ? 'Proposing…' : 'Propose sprint plan'}
                </Button>
              </Inline>
              {plan && plan.capacity === null && (
                <SectionMessage appearance="warning" title="No capacity data">
                  <Text>No velocity history and no capacity given — every item is deferred. Type a capacity above and propose again.</Text>
                </SectionMessage>
              )}
              {plan && plan.planned.length > 0 && (
                <Stack space="space.100">
                  <Heading size="small">
                    Planned: {plan.totalPoints} pts of {plan.capacity} capacity
                    {plan.velocityUsed ? ` (velocity ${plan.velocityUsed})` : ''}
                  </Heading>
                  {plan.planned.map((p) => (
                    <Text key={p.key}>{p.key} — {p.summary} · {p.storyPoints} pts · readiness {p.readiness}</Text>
                  ))}
                  <Button appearance="primary" isDisabled={addingSprint} onClick={addPlannedToSprint}>
                    {addingSprint ? 'Adding…' : `Approve: add ${plan.planned.length} issue(s) to sprint`}
                  </Button>
                </Stack>
              )}
              {plan && plan.deferred.length > 0 && (
                <Stack space="space.100">
                  <Heading size="small">Deferred ({plan.deferred.length})</Heading>
                  {plan.deferred.map((d) => (
                    <Text key={d.key}>{d.key} — {d.reason}</Text>
                  ))}
                </Stack>
              )}
            </Stack>
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

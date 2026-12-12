import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const {Resources:r} = JSON.parse(fs.readFileSync(new URL('./agent-image-capacity.cloudformation.json',import.meta.url)));
test('専用画像ワーカーだけを従来の同時1台まで起動し、独立したSQS起動も用意する',()=>{
  const target = r.Capacity.Properties;
  assert.equal(target.ResourceId,'service/lyra-prod/lyra-prod-agent-generation');
  assert.equal(target.MaxCapacity,1);
  assert.equal(target.MinCapacity,0);
  for (const alarm of [r.Proposal, r.Queued]) {
    assert.equal(alarm.Properties.TreatMissingData,'notBreaching');
    assert.deepEqual(alarm.Properties.AlarmActions,[{Ref:'Wake'}]);
  }
  assert.equal(r.Queued.Properties.MetricName,'ApproximateNumberOfMessagesVisible');
  assert.equal(r.Proposal.Properties.Period,10);
  for (const type of ['Wake','Sleep']) {
    const policy = r[type].Properties.StepScalingPolicyConfiguration;
    assert.equal(policy.AdjustmentType,'ExactCapacity');
    assert.equal(policy.StepAdjustments[0].ScalingAdjustment,type==='Wake'?1:0);
  }
});
test('配送中・待ち・遅延・予熱が全て空の20分間だけ停止し、欠測時は変更しない',()=>{
  const alarm=r.Idle.Properties;
  assert.deepEqual(alarm.AlarmActions,[{Ref:'Sleep'}]);
  assert.equal(alarm.TreatMissingData,'notBreaching');
  assert.equal(alarm.EvaluationPeriods,20);
  const metrics=alarm.Metrics.filter(m=>m.MetricStat);
  for(const m of metrics) {
    assert.equal(m.MetricStat.Period,60);
    assert.equal(m.MetricStat.Stat,'Maximum');
    if(m.Id!=='warm')assert.equal(m.MetricStat.Metric.Dimensions[0].Value,'lyra-prod-agent-generation');
  }
  assert.deepEqual(metrics.map(m=>m.MetricStat.Metric.MetricName),['ApproximateNumberOfMessagesVisible','ApproximateNumberOfMessagesNotVisible','ApproximateNumberOfMessagesDelayed','Warm']);
  const expression=alarm.Metrics.find(m=>m.ReturnData).Expression;
  for (const m of metrics.slice(0,3)) assert.ok(expression.includes('FILL('+m.Id+',-1)>=0'));
  assert.ok(expression.includes('visible+inflight+delayed+FILL(warm,0)'));
  assert.equal(alarm.ComparisonOperator,'LessThanThreshold');
  assert.equal(alarm.Threshold,1);
});

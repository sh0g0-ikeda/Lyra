import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const {Resources:r} = JSON.parse(fs.readFileSync(new URL('./agent-image-capacity.cloudformation.json',import.meta.url)));
// The deployed worker leases one SQS message at a time. Cold-start hints
// must never reset concurrent work to one. Only confirmed idle can target zero.
test('専用画像ワーカーのみ0〜8台、予熱の再通知が並行処理を1台に戻さない',()=>{
  const target = r.Capacity.Properties;
  assert.equal(target.ResourceId,'service/lyra-prod/lyra-prod-agent-generation');
  assert.equal(target.MaxCapacity,8);
  assert.equal(target.MinCapacity,0);
  const fast=r.Proposal.Properties;
  assert.equal(fast.MetricName,'Warm');
  assert.equal(fast.Namespace,'Lyra/Prod/AgentGeneration');
  assert.equal(fast.Period,10);
  assert.deepEqual(fast.AlarmActions,[{Ref:'Wake'}]);
  assert.equal(fast.TreatMissingData,'notBreaching');
  const wake=r.Wake.Properties.StepScalingPolicyConfiguration;
  assert.equal(wake.AdjustmentType,'ChangeInCapacity');
  assert.ok(wake.Cooldown>=fast.Period*fast.EvaluationPeriods);
  assert.deepEqual(wake.StepAdjustments,[{MetricIntervalLowerBound:0,ScalingAdjustment:1}]);
  for(const p of [r.Wake,r.Demand,r.Sleep]){
    assert.deepEqual(p.Properties.ScalingTargetId,{Ref:'Capacity'});
    assert.equal(p.Properties.PolicyType,'StepScaling');
  }
  const sleep=r.Sleep.Properties.StepScalingPolicyConfiguration;
  assert.equal(sleep.AdjustmentType,'ExactCapacity');
  assert.deepEqual(sleep.StepAdjustments,[{MetricIntervalUpperBound:0,ScalingAdjustment:0}]);
});

test('処理中と待ち件数から必要台数を判定し、二重通知・上限超え・空キューを区別する',()=>{
  const alarm=r.Queued.Properties;
  assert.equal(alarm.Threshold,1);
  assert.equal(alarm.EvaluationPeriods,1);
  assert.equal(alarm.ComparisonOperator,'GreaterThanOrEqualToThreshold');
  assert.equal(alarm.TreatMissingData,'notBreaching');
  assert.deepEqual(alarm.AlarmActions,[{Ref:'Demand'}]);
  const stats=alarm.Metrics.filter(m=>m.MetricStat);
  assert.deepEqual(stats.map(m=>m.Id),['visible','inflight','warm']);
  for(const metric of stats){
    assert.deepEqual(metric,r.Idle.Properties.Metrics.find(m=>m.Id===metric.Id));
  }
  assert.deepEqual(alarm.Metrics.filter(m=>m.ReturnData).map(m=>m.Expression),
    ['MAX([FILL(visible,0)+FILL(inflight,0),FILL(warm,0)])']);
  const scale=r.Demand.Properties.StepScalingPolicyConfiguration;
  assert.equal(scale.AdjustmentType,'ExactCapacity');
  assert.equal(scale.MetricAggregationType,'Maximum');
  assert.ok(scale.Cooldown<=60);
  // Step bounds for a >= alarm are inclusive on the lower side and
  // relative to its threshold. Exercise every boundary with no ECS clamp.
  function decision(visible,inflight,warm) {
    const value=Math.max(visible+inflight,warm);
    if(value<alarm.Threshold) return null;
    const offset=value-alarm.Threshold;
    const matches=scale.StepAdjustments.filter(s=>s.MetricIntervalLowerBound<=offset &&
      (s.MetricIntervalUpperBound===undefined || offset<s.MetricIntervalUpperBound));
    assert.equal(matches.length,1);
    return matches[0].ScalingAdjustment;
  }
  assert.equal(decision(0,0,0),null);
  assert.equal(decision(0,0,1),1);
  for(let busy=0;busy<=8;busy++){
    for(let waiting=0;waiting<=11;waiting++){
      if(busy+waiting===0) continue;
      for(const warm of [0,1]) assert.equal(decision(waiting,busy,warm),Math.min(8,busy+waiting));
    }
  }
  assert.equal(decision(10000,8,1),8);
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

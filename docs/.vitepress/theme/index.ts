import { h } from 'vue';
import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import './custom.css';

import NavControlsLeft from './components/NavControlsLeft.vue';
import NavControlsRight from './components/NavControlsRight.vue';
import MermaidLightbox from './components/MermaidLightbox.vue';
import ModuleCompletionBar from './components/ModuleCompletionBar.vue';
import RoadmapTracker from './components/RoadmapTracker.vue';
import OutageQuiz from './components/OutageQuiz.vue';

import CapacityCalculator from './components/calculators/CapacityCalculator.vue';
import AvailabilityTailCalculator from './components/calculators/AvailabilityTailCalculator.vue';
import PgPoolCalculator from './components/calculators/PgPoolCalculator.vue';
import DatabasePickerWizard from './components/calculators/DatabasePickerWizard.vue';
import ApiMessagingWizard from './components/calculators/ApiMessagingWizard.vue';
import BloomHllCalculator from './components/calculators/BloomHllCalculator.vue';
import SloBurnRateCalculator from './components/calculators/SloBurnRateCalculator.vue';

import LoadBalancerSimulator from './components/simulators/LoadBalancerSimulator.vue';
import RateLimiterSimulator from './components/simulators/RateLimiterSimulator.vue';
import StorageEngineSimulator from './components/simulators/StorageEngineSimulator.vue';
import ReplicationFailoverSimulator from './components/simulators/ReplicationFailoverSimulator.vue';
import CacheStampedeSimulator from './components/simulators/CacheStampedeSimulator.vue';
import KafkaRebalanceSimulator from './components/simulators/KafkaRebalanceSimulator.vue';
import RaftElectionSimulator from './components/simulators/RaftElectionSimulator.vue';
import ConsistentHashingSimulator from './components/simulators/ConsistentHashingSimulator.vue';
import QuorumVisualizer from './components/simulators/QuorumVisualizer.vue';
import DeploymentRolloutSimulator from './components/simulators/DeploymentRolloutSimulator.vue';
import CircuitBreakerSimulator from './components/simulators/CircuitBreakerSimulator.vue';
import NewsFeedFanoutSimulator from './components/simulators/NewsFeedFanoutSimulator.vue';

export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      'nav-bar-content-before': () => h(NavControlsLeft),
      'nav-bar-content-after': () => h(NavControlsRight),
      'doc-footer-before': () => h(ModuleCompletionBar),
      'layout-bottom': () => h(MermaidLightbox),
    }),
  enhanceApp({ app }) {
    app.component('RoadmapTracker', RoadmapTracker);
    app.component('OutageQuiz', OutageQuiz);
    app.component('CapacityCalculator', CapacityCalculator);
    app.component('AvailabilityTailCalculator', AvailabilityTailCalculator);
    app.component('PgPoolCalculator', PgPoolCalculator);
    app.component('DatabasePickerWizard', DatabasePickerWizard);
    app.component('ApiMessagingWizard', ApiMessagingWizard);
    app.component('BloomHllCalculator', BloomHllCalculator);
    app.component('SloBurnRateCalculator', SloBurnRateCalculator);
    app.component('LoadBalancerSimulator', LoadBalancerSimulator);
    app.component('RateLimiterSimulator', RateLimiterSimulator);
    app.component('StorageEngineSimulator', StorageEngineSimulator);
    app.component('ReplicationFailoverSimulator', ReplicationFailoverSimulator);
    app.component('CacheStampedeSimulator', CacheStampedeSimulator);
    app.component('KafkaRebalanceSimulator', KafkaRebalanceSimulator);
    app.component('RaftElectionSimulator', RaftElectionSimulator);
    app.component('ConsistentHashingSimulator', ConsistentHashingSimulator);
    app.component('QuorumVisualizer', QuorumVisualizer);
    app.component('DeploymentRolloutSimulator', DeploymentRolloutSimulator);
    app.component('CircuitBreakerSimulator', CircuitBreakerSimulator);
    app.component('NewsFeedFanoutSimulator', NewsFeedFanoutSimulator);
  },
} satisfies Theme;

import * as React from 'react';
import { MainLayout } from './layouts/MainLayout';
import { HomePage } from './pages/HomePage';
import { PlanJourneyPage } from './pages/PlanJourneyPage';
import { AboutPage } from './pages/AboutPage';
import { LoginPlaceholderModal } from './components/LoginPlaceholderModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useJourneyPlanner } from './hooks/useJourneyPlanner';
import type { AppRoute } from './types/journey';

export default function App() {
  const [activeRoute, setActiveRoute] = React.useState<AppRoute>('home');
  const [loginOpen, setLoginOpen] = React.useState(false);

  const planner = useJourneyPlanner();

  const handleLaunchFromHome = () => {
    if (planner.fromLocation && planner.toLocation) {
      planner.findRoutes();
    }
    setActiveRoute('plan');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectCorridor = (fromId: string, toId: string) => {
    planner.selectCorridor(fromId, toId);
    setActiveRoute('plan');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <ErrorBoundary>
      <MainLayout
        activeRoute={activeRoute}
        onNavigate={setActiveRoute}
        onOpenLogin={() => setLoginOpen(true)}
      >
        {activeRoute === 'home' && (
          <HomePage
            fromLocation={planner.fromLocation}
            toLocation={planner.toLocation}
            onSelectFrom={planner.setFromLocation}
            onSelectTo={planner.setToLocation}
            onSwap={planner.swapLocations}
            departureDateTime={planner.departureDateTime}
            onDepartureChange={planner.setDepartureDateTime}
            onUseCurrentLocation={planner.useCurrentLocation}
            locating={planner.locating}
            locationNotice={planner.locationNotice}
            detectedLocation={planner.detectedLocation}
            onLookupDetectedAddress={() => {
              void planner.lookupDetectedLocationAddress();
            }}
            onUseDetectedAsOrigin={planner.useDetectedAsOrigin}
            onDismissDetectedLocation={planner.dismissDetectedLocation}
            searching={planner.searching}
            searchError={planner.searchError}
            userLocation={planner.userLocation}
            onLaunchSearch={handleLaunchFromHome}
            onSelectCorridor={handleSelectCorridor}
            onOpenAbout={() => {
              setActiveRoute('about');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {activeRoute === 'plan' && (
          <PlanJourneyPage
            fromLocation={planner.fromLocation}
            toLocation={planner.toLocation}
            onSelectFrom={planner.setFromLocation}
            onSelectTo={planner.setToLocation}
            onSwap={planner.swapLocations}
            departureDateTime={planner.departureDateTime}
            onDepartureChange={planner.setDepartureDateTime}
            onUseCurrentLocation={planner.useCurrentLocation}
            locating={planner.locating}
            locationNotice={planner.locationNotice}
            detectedLocation={planner.detectedLocation}
            onLookupDetectedAddress={() => {
              void planner.lookupDetectedLocationAddress();
            }}
            onUseDetectedAsOrigin={planner.useDetectedAsOrigin}
            onDismissDetectedLocation={planner.dismissDetectedLocation}
            searching={planner.searching}
            searchError={planner.searchError}
            plannerNotice={planner.plannerNotice}
            dataMode={planner.dataMode}
            hasSearched={planner.hasSearched}
            onFindRoutes={() => planner.findRoutes()}
            filters={planner.filters}
            onFiltersChange={planner.setFilters}
            onResetFilters={planner.resetFilters}
            allJourneys={planner.allJourneys}
            visibleJourneys={planner.visibleJourneys}
            selectedJourney={planner.selectedJourney}
            onSelectJourney={planner.setSelectedJourneyId}
            userLocation={planner.userLocation}
          />
        )}

        {activeRoute === 'about' && <AboutPage />}

        <LoginPlaceholderModal
          open={loginOpen}
          onClose={() => setLoginOpen(false)}
        />
      </MainLayout>
    </ErrorBoundary>
  );
}

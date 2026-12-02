// Copyright ProjectGame. All Rights Reserved.

#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "Containers/Ticker.h"
#include "Phase0RepSmokeSubsystem.generated.h"

class APhase0RepTestActor;

/**
 * Tier 2 two-process replication smoke driver (Test.Phase0.ReplicationSmoke), activated only by -Phase0RepSmoke.
 *  - Server (listen or dedicated): spawns APhase0RepTestActor and increments ReplicatedCounter every 0.5 s up to
 *    -Phase0RepTarget=N (default 5), then keeps the value stable until -Phase0RepServerTimeout (default 120 s).
 *  - Client: waits for the replicated actor, logs each OnRep, and exits 0 once Counter >= Target
 *    ("[Test.Phase0.ReplicationSmoke] RESULT=PASS"), or exits 2 on timeout ("RESULT=FAIL").
 * Driven by AI_Workflow/Automation/cli/run_tests.sh --net.
 */
UCLASS()
class PROJECTGAME_API UPhase0RepSmokeSubsystem : public UGameInstanceSubsystem
{
	GENERATED_BODY()

public:
	virtual bool ShouldCreateSubsystem(UObject* Outer) const override;
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;
	virtual void Deinitialize() override;

private:
	bool Tick(float DeltaTime);
	void HandleCounter(int32 NewValue);
	void Finish(bool bPass, const FString& Reason);

	FTSTicker::FDelegateHandle TickerHandle;
	TWeakObjectPtr<APhase0RepTestActor> TestActor;
	double StartSeconds = 0.0;
	double LastIncrementSeconds = 0.0;
	double FirstClientSeconds = -1.0;
	double TimeoutSeconds = 120.0;
	int32 TargetCount = 5;
	bool bFinished = false;
	bool bBoundClientDelegate = false;
};

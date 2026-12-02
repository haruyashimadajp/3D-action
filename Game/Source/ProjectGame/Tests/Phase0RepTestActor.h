// Copyright ProjectGame. All Rights Reserved.

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "Phase0RepTestActor.generated.h"

/** Minimal replicated actor for the Tier 2 replication smoke test (Test.Phase0.ReplicationSmoke). */
UCLASS(NotBlueprintable, NotPlaceable)
class PROJECTGAME_API APhase0RepTestActor : public AActor
{
	GENERATED_BODY()

public:
	APhase0RepTestActor();

	virtual void GetLifetimeReplicatedProps(TArray<FLifetimeProperty>& OutLifetimeProps) const override;

	/** Server-only: increments the replicated counter. */
	void ServerIncrement();

	int32 GetReplicatedCounter() const { return ReplicatedCounter; }

	/** Fired on clients when ReplicatedCounter arrives. */
	DECLARE_MULTICAST_DELEGATE_OneParam(FOnCounterReplicated, int32 /*NewValue*/);
	FOnCounterReplicated OnCounterReplicated;

protected:
	UPROPERTY(ReplicatedUsing = OnRep_ReplicatedCounter)
	int32 ReplicatedCounter = 0;

	UFUNCTION()
	void OnRep_ReplicatedCounter();
};

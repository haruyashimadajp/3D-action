// Copyright ProjectGame. All Rights Reserved.

#include "Tests/Phase0RepTestActor.h"
#include "Net/UnrealNetwork.h"
#include "ProjectGame.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(Phase0RepTestActor)

APhase0RepTestActor::APhase0RepTestActor()
{
	bReplicates = true;
	bAlwaysRelevant = true;
	SetNetUpdateFrequency(10.f);
	PrimaryActorTick.bCanEverTick = false;
}

void APhase0RepTestActor::GetLifetimeReplicatedProps(TArray<FLifetimeProperty>& OutLifetimeProps) const
{
	Super::GetLifetimeReplicatedProps(OutLifetimeProps);
	DOREPLIFETIME(APhase0RepTestActor, ReplicatedCounter);
}

void APhase0RepTestActor::ServerIncrement()
{
	if (HasAuthority())
	{
		++ReplicatedCounter;
		ForceNetUpdate();
		UE_LOG(LogProjectGame, Log, TEXT("[Test.Phase0.ReplicationSmoke] SERVER ReplicatedCounter=%d"), ReplicatedCounter);
	}
}

void APhase0RepTestActor::OnRep_ReplicatedCounter()
{
	UE_LOG(LogProjectGame, Log, TEXT("[Test.Phase0.ReplicationSmoke] CLIENT OnRep ReplicatedCounter=%d"), ReplicatedCounter);
	OnCounterReplicated.Broadcast(ReplicatedCounter);
}

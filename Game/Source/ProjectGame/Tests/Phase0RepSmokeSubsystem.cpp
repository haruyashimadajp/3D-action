// Copyright ProjectGame. All Rights Reserved.

#include "Tests/Phase0RepSmokeSubsystem.h"
#include "Tests/Phase0RepTestActor.h"
#include "ProjectGame.h"
#include "Engine/Engine.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "HAL/PlatformMisc.h"
#include "HAL/PlatformTime.h"
#include "Misc/CommandLine.h"
#include "Misc/Parse.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(Phase0RepSmokeSubsystem)

#define PHASE0_REP_TAG TEXT("[Test.Phase0.ReplicationSmoke]")

bool UPhase0RepSmokeSubsystem::ShouldCreateSubsystem(UObject* Outer) const
{
#if UE_BUILD_SHIPPING
	return false;
#else
	return FParse::Param(FCommandLine::Get(), TEXT("Phase0RepSmoke"));
#endif
}

void UPhase0RepSmokeSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
	Super::Initialize(Collection);
	FParse::Value(FCommandLine::Get(), TEXT("Phase0RepTarget="), TargetCount);
	FParse::Value(FCommandLine::Get(), TEXT("Phase0RepTimeout="), TimeoutSeconds);
	StartSeconds = FPlatformTime::Seconds();
	TickerHandle = FTSTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateUObject(this, &UPhase0RepSmokeSubsystem::Tick), 0.1f);
	UE_LOG(LogProjectGame, Log, TEXT("%s Driver active (Target=%d, Timeout=%.0fs)."), PHASE0_REP_TAG, TargetCount, TimeoutSeconds);
}

void UPhase0RepSmokeSubsystem::Deinitialize()
{
	if (TickerHandle.IsValid())
	{
		FTSTicker::RemoveTicker(TickerHandle);
		TickerHandle.Reset();
	}
	Super::Deinitialize();
}

bool UPhase0RepSmokeSubsystem::Tick(float DeltaTime)
{
	if (bFinished)
	{
		return true;
	}

	const double Now = FPlatformTime::Seconds();
	UWorld* World = GetGameInstance() ? GetGameInstance()->GetWorld() : nullptr;
	const ENetMode NetMode = World ? World->GetNetMode() : NM_Standalone;

	if (World && World->HasBegunPlay() && (NetMode == NM_ListenServer || NetMode == NM_DedicatedServer))
	{
		if (!TestActor.IsValid())
		{
			FActorSpawnParameters Params;
			Params.SpawnCollisionHandlingOverride = ESpawnActorCollisionHandlingMethod::AlwaysSpawn;
			TestActor = World->SpawnActor<APhase0RepTestActor>(APhase0RepTestActor::StaticClass(), FTransform::Identity, Params);
			LastIncrementSeconds = Now;
			UE_LOG(LogProjectGame, Log, TEXT("%s SERVER spawned %s (NetMode=%d)."), PHASE0_REP_TAG, *GetNameSafe(TestActor.Get()), int32(NetMode));
		}
		// Only start counting once a client connection exists so every increment is observable.
		const bool bHasClient = World->GetNetDriver() && World->GetNetDriver()->ClientConnections.Num() > 0;
		if (bHasClient && TestActor.IsValid() && TestActor->GetReplicatedCounter() < TargetCount && Now - LastIncrementSeconds >= 0.5)
		{
			TestActor->ServerIncrement();
			LastIncrementSeconds = Now;
		}
		// Server timeout clock starts at the first client connection (client cold-start may compile shaders for minutes).
		if (bHasClient && FirstClientSeconds < 0.0)
		{
			FirstClientSeconds = Now;
			UE_LOG(LogProjectGame, Log, TEXT("%s SERVER client connected; starting increments."), PHASE0_REP_TAG);
		}
		const double ServerClock = FirstClientSeconds >= 0.0 ? FirstClientSeconds : StartSeconds;
		const double ServerTimeout = FirstClientSeconds >= 0.0 ? TimeoutSeconds : TimeoutSeconds * 4.0;
		if (Now - ServerClock > ServerTimeout)
		{
			Finish(TestActor.IsValid() && TestActor->GetReplicatedCounter() >= TargetCount, TEXT("server timeout reached"));
		}
		return true;
	}

	if (World && NetMode == NM_Client)
	{
		if (!bBoundClientDelegate)
		{
			TActorIterator<APhase0RepTestActor> It(World);
			if (It)
			{
				TestActor = *It;
				TestActor->OnCounterReplicated.AddUObject(this, &UPhase0RepSmokeSubsystem::HandleCounter);
				bBoundClientDelegate = true;
				UE_LOG(LogProjectGame, Log, TEXT("%s CLIENT found replicated actor %s (initial Counter=%d)."), PHASE0_REP_TAG, *It->GetName(), It->GetReplicatedCounter());
				HandleCounter(It->GetReplicatedCounter());
			}
		}
	}

	if (Now - StartSeconds > TimeoutSeconds)
	{
		Finish(false, FString::Printf(TEXT("timeout (NetMode=%d, actorFound=%d, counter=%d)"),
			int32(NetMode), TestActor.IsValid() ? 1 : 0, TestActor.IsValid() ? TestActor->GetReplicatedCounter() : -1));
	}
	return true;
}

void UPhase0RepSmokeSubsystem::HandleCounter(int32 NewValue)
{
	if (!bFinished && NewValue >= TargetCount)
	{
		Finish(true, FString::Printf(TEXT("client observed server-replicated ReplicatedCounter=%d >= %d"), NewValue, TargetCount));
	}
}

void UPhase0RepSmokeSubsystem::Finish(bool bPass, const FString& Reason)
{
	bFinished = true;
	UE_LOG(LogProjectGame, Display, TEXT("%s RESULT=%s (%s)"), PHASE0_REP_TAG, bPass ? TEXT("PASS") : TEXT("FAIL"), *Reason);
	FPlatformMisc::RequestExitWithStatus(false, bPass ? 0 : 2, TEXT("UPhase0RepSmokeSubsystem"));
}

#undef PHASE0_REP_TAG

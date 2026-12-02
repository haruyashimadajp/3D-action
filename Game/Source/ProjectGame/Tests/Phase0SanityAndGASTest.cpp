// Copyright ProjectGame. All Rights Reserved.

#include "CoreMinimal.h"
#include "Misc/AutomationTest.h"

#if WITH_DEV_AUTOMATION_TESTS

#include "AbilitySystemComponent.h"
#include "Engine/Engine.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "GameplayTagContainer.h"
#include "NativeGameplayTags.h"

// Native tags (no INI dependency). Taxonomy per TDD-001 §4.3.
UE_DEFINE_GAMEPLAY_TAG_STATIC(TAG_Phase0_StateCombatADS, "State.Combat.ADS");
UE_DEFINE_GAMEPLAY_TAG_STATIC(TAG_Phase0_StateCombatSprinting, "State.Combat.Sprinting");
UE_DEFINE_GAMEPLAY_TAG_STATIC(TAG_Phase0_StateCombat, "State.Combat");

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FPhase0SanityAndGASTest, "Test.Phase0.SanityAndGAS",
	EAutomationTestFlags::EditorContext | EAutomationTestFlags::ClientContext | EAutomationTestFlags::ProductFilter)

bool FPhase0SanityAndGASTest::RunTest(const FString& Parameters)
{
	// --- 1. Architecture sanity: Apple builds must be native arm64 (no Rosetta / x86_64 slice).
#if PLATFORM_MAC
	TestTrue(TEXT("macOS build is arm64 (PLATFORM_CPU_ARM_FAMILY)"), PLATFORM_CPU_ARM_FAMILY != 0);
#endif
	AddInfo(FString::Printf(TEXT("Platform=%s, PointerSize=%d"), ANSI_TO_TCHAR(FPlatformProperties::IniPlatformName()), int32(sizeof(void*))));
	TestEqual(TEXT("64-bit pointers"), int32(sizeof(void*)), 8);

	// --- 2. Native gameplay tags resolve without any DefaultGameplayTags.ini entry.
	const FGameplayTag ADS = TAG_Phase0_StateCombatADS;
	const FGameplayTag Parent = TAG_Phase0_StateCombat;
	TestTrue(TEXT("Native tag State.Combat.ADS is valid"), ADS.IsValid());
	TestTrue(TEXT("State.Combat.ADS matches parent State.Combat"), ADS.MatchesTag(Parent));
	TestFalse(TEXT("State.Combat does not exact-match State.Combat.ADS"), Parent.MatchesTagExact(ADS));

	// --- 3. UAbilitySystemComponent creation + loose tag matching on a transient game world.
	UWorld* World = UWorld::CreateWorld(EWorldType::Game, /*bInformEngineOfWorld*/ false, TEXT("Phase0SanityWorld"));
	if (!TestNotNull(TEXT("Transient world created"), World))
	{
		return false;
	}
	FWorldContext& Context = GEngine->CreateNewWorldContext(EWorldType::Game);
	Context.SetCurrentWorld(World);
	World->InitializeActorsForPlay(FURL());

	AActor* Owner = World->SpawnActor<AActor>();
	TestNotNull(TEXT("Owner actor spawned"), Owner);
	if (Owner)
	{
		UAbilitySystemComponent* ASC = NewObject<UAbilitySystemComponent>(Owner, TEXT("Phase0ASC"));
		TestNotNull(TEXT("UAbilitySystemComponent created"), ASC);
		if (ASC)
		{
			ASC->RegisterComponent();
			ASC->SetReplicationMode(EGameplayEffectReplicationMode::Mixed);
			ASC->InitAbilityActorInfo(Owner, Owner);
			TestTrue(TEXT("ASC owner/avatar initialised"), ASC->GetOwnerActor() == Owner && ASC->GetAvatarActor() == Owner);

			TestFalse(TEXT("ASC starts without State.Combat.ADS"), ASC->HasMatchingGameplayTag(ADS));
			ASC->AddLooseGameplayTag(ADS);
			TestTrue(TEXT("ASC has State.Combat.ADS after AddLooseGameplayTag"), ASC->HasMatchingGameplayTag(ADS));
			TestTrue(TEXT("ASC matches parent State.Combat via hierarchy"), ASC->HasMatchingGameplayTag(Parent));
			TestFalse(TEXT("ASC does not have State.Combat.Sprinting"), ASC->HasMatchingGameplayTag(TAG_Phase0_StateCombatSprinting));
			TestEqual(TEXT("Tag count == 1"), ASC->GetTagCount(ADS), 1);
			ASC->RemoveLooseGameplayTag(ADS);
			TestFalse(TEXT("Tag removed"), ASC->HasMatchingGameplayTag(ADS));
		}
	}

	GEngine->DestroyWorldContext(World);
	World->DestroyWorld(false);
	return !HasAnyErrors();
}

#endif // WITH_DEV_AUTOMATION_TESTS

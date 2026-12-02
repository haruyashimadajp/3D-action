// Copyright ProjectGame. All Rights Reserved.

#include "Bench/BenchHISMScatterActor.h"
#include "Components/HierarchicalInstancedStaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInterface.h"
#include "Math/RandomStream.h"

#include UE_INLINE_GENERATED_CPP_BY_NAME(BenchHISMScatterActor)

ABenchHISMScatterActor::ABenchHISMScatterActor()
{
	PrimaryActorTick.bCanEverTick = false;
	Instances = CreateDefaultSubobject<UHierarchicalInstancedStaticMeshComponent>(TEXT("Instances"));
	Instances->SetMobility(EComponentMobility::Static);
	Instances->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	Instances->SetCastShadow(true);
	// Dense masked foliage must not enter the global distance-field scene: Phase 0 profiling showed
	// DistanceFieldShadows = 11.6 ms GPU on the foliage-heavy camera with ~72k card instances (TASK-001 report §4).
	Instances->bAffectDistanceFieldLighting = false;
	RootComponent = Instances;
}

void ABenchHISMScatterActor::OnConstruction(const FTransform& Transform)
{
	Super::OnConstruction(Transform);
	if (Instances && Mesh && Instances->GetInstanceCount() == 0)
	{
		Regenerate();
	}
}

void ABenchHISMScatterActor::Regenerate()
{
	if (!Instances)
	{
		return;
	}
	Instances->ClearInstances();
	Instances->SetStaticMesh(Mesh);
	if (Material)
	{
		const int32 NumMaterials = FMath::Max(1, Instances->GetNumMaterials());
		for (int32 Index = 0; Index < NumMaterials; ++Index)
		{
			Instances->SetMaterial(Index, Material);
		}
	}
	Instances->SetCullDistances(0, FMath::RoundToInt(CullDistance));
	if (!Mesh)
	{
		return;
	}

	FRandomStream Rng(Seed);
	const bool bHasExclusion = ExclusionBox.bIsValid && ExclusionBox.GetArea() > 0.0;
	const FRotator Upright = bStandUpright ? FRotator(0.0, 0.0, 90.0) : FRotator::ZeroRotator;

	TArray<FTransform> Transforms;
	Transforms.Reserve(ClusterCount * CardsPerCluster);
	int32 Placed = 0;
	int32 Attempts = 0;
	while (Placed < ClusterCount && Attempts < ClusterCount * 10)
	{
		++Attempts;
		const FVector2D P(Rng.FRandRange(-HalfExtent.X, HalfExtent.X), Rng.FRandRange(-HalfExtent.Y, HalfExtent.Y));
		if (bHasExclusion && ExclusionBox.IsInside(P))
		{
			continue;
		}
		const double Scale = Rng.FRandRange(ScaleRange.X, ScaleRange.Y);
		const double BaseYaw = Rng.FRandRange(0.0, 360.0);
		for (int32 Card = 0; Card < CardsPerCluster; ++Card)
		{
			const FRotator Yaw(0.0, BaseYaw + Card * (180.0 / CardsPerCluster), 0.0);
			const FQuat Rot = Yaw.Quaternion() * Upright.Quaternion();
			Transforms.Emplace(Rot, FVector(P.X, P.Y, 0.0), BaseScale * Scale);
		}
		++Placed;
	}
	Instances->AddInstances(Transforms, /*bShouldReturnIndices*/ false);
}
